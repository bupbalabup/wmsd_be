import { ApiError } from "../../shared/utils/ApiError.js";

// Five wrong sign-ins for the same login name from the same address within 15 minutes block that pair
// for 5 minutes, as the login page already tells the user. A correct sign-in clears the count.
// Keying by address too keeps a stranger elsewhere from locking the real user out.
// Counters live in memory: the Worker serves the API from one Durable Object and a local run is one
// process. A restart clears them, which only ends a block early.
export const MAX_FAILED_LOGINS = 5;
export const LOGIN_WINDOW_MS = 15 * 60 * 1000;
export const LOGIN_BLOCK_MS = 5 * 60 * 1000;
const MAX_TRACKED = 10_000;
const failures = new Map();

const keyOf = (identifier, ip) =>
  `${String(identifier ?? "").trim().toLowerCase()}|${ip ?? ""}`;

function prune(now) {
  for (const [key, entry] of failures)
    if ((entry.blockedUntil ?? entry.firstAt + LOGIN_WINDOW_MS) <= now) failures.delete(key);
  // Still full: drop the oldest entries.
  for (const key of failures.keys()) {
    if (failures.size <= MAX_TRACKED) break;
    failures.delete(key);
  }
}

export function assertLoginAllowed(identifier, ip, now = Date.now()) {
  const blockedUntil = failures.get(keyOf(identifier, ip))?.blockedUntil;
  if (!blockedUntil || blockedUntil <= now) return;
  const wait = Math.ceil((blockedUntil - now) / 1000);
  throw new ApiError(
    429,
    `Bạn đã nhập sai ${MAX_FAILED_LOGINS} lần liên tiếp. Vui lòng thử lại sau ${Math.ceil(wait / 60)} phút`,
    { code: "LOGIN_TEMPORARILY_BLOCKED", details: { retryAfterSeconds: wait } },
  );
}

export function recordLoginFailure(identifier, ip, now = Date.now()) {
  const key = keyOf(identifier, ip);
  let entry = failures.get(key);
  const expired = entry && (entry.blockedUntil ?? entry.firstAt + LOGIN_WINDOW_MS) <= now;
  if (!entry || expired) entry = { count: 0, firstAt: now };
  entry.count += 1;
  if (entry.count >= MAX_FAILED_LOGINS) entry.blockedUntil = now + LOGIN_BLOCK_MS;
  failures.delete(key);
  failures.set(key, entry);
  if (failures.size > MAX_TRACKED) prune(now);
}

export function clearLoginFailures(identifier, ip) {
  failures.delete(keyOf(identifier, ip));
}
