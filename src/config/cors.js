// Browsers may call the API with credentials only from the web app: APP_URL plus any CORS_ORIGINS
// (comma-separated). Outside production, localhost pages are also accepted for development.
// Requests without an Origin header (same origin, the Vite proxy, curl, cron) are not affected.
const originOf = (value) => {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
};

export function isAllowedOrigin(origin, env = process.env) {
  if (!origin) return true;
  const requested = originOf(origin);
  if (!requested) return false;
  const configured = [env.APP_URL, ...(env.CORS_ORIGINS ?? "").split(",")]
    .map((value) => value?.trim())
    .filter(Boolean)
    .map(originOf);
  if (configured.includes(requested)) return true;
  if (env.NODE_ENV === "production") return false;
  return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(requested).hostname);
}

export const corsOptions = {
  origin: (origin, callback) => callback(null, isAllowedOrigin(origin)),
  credentials: true,
};
