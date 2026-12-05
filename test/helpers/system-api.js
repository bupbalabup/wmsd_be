import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';

export async function startSystemApi(t) {
  process.env.JWT_SECRET = randomUUID();
  const { default: app } = await import('../../src/app.js');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve())));
  const base = 'http://127.0.0.1:' + server.address().port + '/api';

  async function request(path, token, body) {
    const response = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json', ...(token && { authorization: 'Bearer ' + token }) },
      body: body && JSON.stringify(body),
    });
    const result = await response.json();
    if (!response.ok) throw Object.assign(new Error(path + ' returned ' + response.status + ': ' + result.message), {data: result});
    return result.data;
  }

  return async function login(username, password) {
    const { accessToken } = await request('/auth/login', null, { username, password });
    assert.ok(accessToken);
    return {
      baseUrl: base,
      get: path => request(path, accessToken),
      post: (path, body) => request(path, accessToken, { idempotencyKey: randomUUID(), ...body }),
    };
  };
}
