/**
 * Rate Limiter — Upstash Redis REST API with automatic in-memory fallback.
 *
 * Supports 12 rate limit tiers across auth, API, webhooks, AI, messaging, and payments.
 * When UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN are configured, uses atomic
 * Redis INCR + EXPIRE (NX) pipelines via REST; otherwise falls back seamlessly to in-memory windows.
 */

const rateLimits = new Map();
let _redisClient = undefined; // undefined = uninitialized, null = disabled

// ────────────────────────────────────────────────────────
//  Preset configurations (12 tiers)
// ────────────────────────────────────────────────────────
export const RATE_LIMITS = {
  auth:        { limit: 5,  windowMs: 15 * 60 * 1000 }, // 5 / 15 min
  api:         { limit: 30, windowMs: 60 * 1000 },      // 30 / 1 min
  api_read:    { limit: 60, windowMs: 60 * 1000 },      // 60 / 1 min
  webhook:     { limit: 60, windowMs: 60 * 1000 },      // 60 / 1 min
  admin:       { limit: 10, windowMs: 5 * 60 * 1000 },  // 10 / 5 min
  email:       { limit: 5,  windowMs: 5 * 60 * 1000 },  // 5 / 5 min
  ai:          { limit: 10, windowMs: 60 * 1000 },      // 10 / 1 min
  ai_image:    { limit: 3,  windowMs: 60 * 1000 },      // 3 / 1 min
  messaging:   { limit: 10, windowMs: 60 * 1000 },      // 10 / 1 min
  broadcast:   { limit: 3,  windowMs: 5 * 60 * 1000 },  // 3 / 5 min
  public_spam: { limit: 5,  windowMs: 10 * 60 * 1000 }, // 5 / 10 min
  payment:     { limit: 5,  windowMs: 60 * 1000 },      // 5 / 1 min
};

/**
 * Lightweight Upstash Redis REST client with zero external package dependency.
 * Implements incr, expire, and multi() pipeline matching the Upstash SDK interface.
 */
function createUpstashRestClient(url, token) {
  const baseUrl = url.replace(/\/$/, "");
  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`,
  };

  async function command(args) {
    const res = await fetch(baseUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(args),
    });
    if (!res.ok) throw new Error(`Upstash REST error: ${res.status}`);
    const data = await res.json();
    return data?.result;
  }

  return {
    incr(key) {
      return command(["INCR", key]);
    },
    expire(key, seconds, opts) {
      const cmd = ["EXPIRE", key, seconds];
      if (opts?.nx) cmd.push("NX");
      return command(cmd);
    },
    multi() {
      const cmds = [];
      const pipe = {
        incr(key) {
          cmds.push(["INCR", key]);
          return pipe;
        },
        expire(key, seconds, opts) {
          const cmd = ["EXPIRE", key, seconds];
          if (opts?.nx) cmd.push("NX");
          cmds.push(cmd);
          return pipe;
        },
        async exec() {
          const res = await fetch(`${baseUrl}/pipeline`, {
            method: "POST",
            headers,
            body: JSON.stringify(cmds),
          });
          if (!res.ok) throw new Error(`Upstash pipeline error: ${res.status}`);
          const data = await res.json();
          return Array.isArray(data) ? data.map((d) => d?.result) : [];
        },
      };
      return pipe;
    },
  };
}

/**
 * Lazy-initialize and cache Upstash Redis client when env vars are present.
 */
export function getRedisClient() {
  if (_redisClient !== undefined) return _redisClient;
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) {
    _redisClient = null;
    return null;
  }
  _redisClient = createUpstashRestClient(url, token);
  return _redisClient;
}

export function __setRedisClientForTesting(client) {
  _redisClient = client;
}

export function __resetRateLimiterForTesting() {
  rateLimits.clear();
  _redisClient = undefined;
}

function checkInMemory(key, limit, windowMs) {
  const now = Date.now();
  const record = rateLimits.get(key);

  if (!record || now - record.startTime > windowMs) {
    rateLimits.set(key, { count: 1, startTime: now });
    return { limited: false, remaining: Math.max(0, limit - 1), resetAt: now + windowMs };
  }

  record.count += 1;
  const remaining = Math.max(0, limit - record.count);
  const limited = record.count > limit;

  return { limited, remaining, resetAt: record.startTime + windowMs };
}

/**
 * Checks if a key has exceeded the limit within the time window.
 * Returns a synchronous object on the in-memory path and a Promise when Redis is enabled.
 */
export function checkRateLimit(key, limit = 10, windowMs = 10000) {
  if (typeof limit === "string" && RATE_LIMITS[limit]) {
    windowMs = RATE_LIMITS[limit].windowMs;
    limit = RATE_LIMITS[limit].limit;
  }

  const redis = getRedisClient();
  if (redis) {
    const redisKey = `ratelimit:${key}`;
    const ttlSeconds = Math.max(1, Math.ceil(windowMs / 1000));
    const resetAt = Date.now() + windowMs;

    return (async () => {
      try {
        const pipe = redis.multi();
        pipe.incr(redisKey);
        pipe.expire(redisKey, ttlSeconds, { nx: true });
        const results = await pipe.exec();
        const count = Number(results?.[0] ?? 1);
        const remaining = Math.max(0, limit - count);
        const limited = count > limit;
        return { limited, remaining, resetAt };
      } catch {
        return checkInMemory(key, limit, windowMs);
      }
    })();
  }

  return checkInMemory(key, limit, windowMs);
}

/**
 * Backwards-compatible wrapper — returns boolean (or Promise<boolean> when Redis is enabled)
 */
export function isRateLimited(key, limit = 10, windowMs = 10000) {
  const result = checkRateLimit(key, limit, windowMs);
  if (result && typeof result.then === "function") {
    return result.then((r) => r.limited);
  }
  return result.limited;
}

/**
 * Get the client IP from a request object
 */
export function getClientIp(request) {
  return (
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip") ||
    request.headers.get("cf-connecting-ip") ||
    "unknown"
  );
}

/**
 * Create a rate limit key combining IP and route path
 */
export function createRateLimitKey(request, suffix = "") {
  const ip = getClientIp(request);
  const path = new URL(request.url).pathname;
  return `${ip}:${path}${suffix ? ":" + suffix : ""}`;
}

/**
 * Return a standard 429 rate limit response
 */
export function rateLimitResponse(resetAt) {
  const retryAfter = Math.max(1, Math.ceil((resetAt - Date.now()) / 1000));
  return Response.json(
    { error: "Too many requests. Please try again later.", retryAfter },
    {
      status: 429,
      headers: {
        "Retry-After": String(retryAfter),
        "X-RateLimit-Reset": String(Math.ceil(resetAt / 1000)),
      },
    }
  );
}

// Periodic cleanup to prevent memory leaks in long-lived Node processes
const MAX_WINDOW = 15 * 60 * 1000;
const cleanupInterval = setInterval(() => {
  const now = Date.now();
  for (const [key, record] of rateLimits.entries()) {
    if (now - record.startTime > MAX_WINDOW) {
      rateLimits.delete(key);
    }
  }
}, 5 * 60 * 1000);
if (typeof cleanupInterval.unref === "function") {
  cleanupInterval.unref();
}
