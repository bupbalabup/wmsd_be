import { httpServerHandler } from 'cloudflare:node';
import { DurableObject } from 'cloudflare:workers';
import { isAllowedOrigin } from './config/cors.js';

// Keep module top-level work minimal: Workers reject a deploy when startup exceeds the CPU limit (error 10021).
// Mongoose, the Express app and every route/model are loaded lazily on the first request instead.
const port = 3000;
let expressHandler;
function getExpress() {
  expressHandler ??= import('./app.js').then(({ createApp }) => {
    createApp({ logRequests: false, secureCookies: true, trustCloudflareIp: true }).listen(port);
    return httpServerHandler({ port });
  });
  return expressHandler;
}

// The API and its existing models share a single MongoDB pool in this object.
export class Backend extends DurableObject {
  async connect() {
    if (!this.env.MONGODB_URI || !this.env.JWT_SECRET || !this.env.REFRESH_TOKEN_SECRET) {
      const error = new Error('Configure MONGODB_URI, JWT_SECRET and REFRESH_TOKEN_SECRET');
      error.name = 'MissingWorkerSecrets';
      throw error;
    }
    const { default: mongoose } = await import('mongoose');
    if (this.connecting) return this.connecting;
    if (mongoose.connection.readyState === mongoose.STATES.connected) return;

    // A previously opened pool can become stale after the object has been idle.
    this.connecting = (async () => {
      if (mongoose.connection.getClient()) await mongoose.connection.close();
      await mongoose.connect(this.env.MONGODB_URI, {
        maxPoolSize: 5,
        minPoolSize: 0,
        maxIdleTimeMS: 20000,
        serverSelectionTimeoutMS: 5000,
      });
    })().finally(() => {
      this.connecting = undefined;
    });
    return this.connecting;
  }

  async fetch(request) {
    const path = new URL(request.url).pathname;
    // Preflight and health checks never need MongoDB.
    const needsDb = request.method !== 'OPTIONS' && path !== '/api/health' && path !== '/api/health/';
    if (needsDb) {
      try {
        await this.connect();
      } catch (error) {
        console.error('Worker database unavailable', error.name);
        const headers = new Headers();
        const origin = request.headers.get('origin');
        if (origin && isAllowedOrigin(origin, this.env)) {
          headers.set('Access-Control-Allow-Origin', origin);
          headers.set('Access-Control-Allow-Credentials', 'true');
          headers.set('Vary', 'Origin');
        }
        return Response.json({ message: 'Backend unavailable' }, { status: 503, headers });
      }
    }
    return (await getExpress()).fetch(request, this.env, this.ctx);
  }

  // Cron: business notifications (when NOTIFICATIONS_START_AT is set), low-stock scan and notification emails.
  async processNotifications() {
    let cutoff = null;
    if (this.env.NOTIFICATIONS_START_AT) {
      cutoff = new Date(this.env.NOTIFICATIONS_START_AT);
      if (!Number.isFinite(+cutoff)) throw new Error('Invalid NOTIFICATIONS_START_AT');
    }
    await this.connect();
    const { runBackgroundJobs } = await import('./modules/notifications/background.js');
    await runBackgroundJobs({ cutoff });
  }
}

export default {
  fetch(request, env) {
    return env.BACKEND.getByName('api').fetch(request);
  },
  async scheduled(_event, env) {
    await env.BACKEND.getByName('api').processNotifications();
  },
};
