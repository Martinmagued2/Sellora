/**
 * Per-Session Signed 2FA Verification Cookie (Web Crypto — works in Edge Proxy & Node API routes)
 *
 * Security invariants:
 * - Binds 2FA verification to a specific browser session via an HttpOnly, SameSite=Lax signed cookie
 *   rather than an account-wide DB timestamp that would unlock all other sessions/devices.
 * - Includes userId + session fingerprint (hash of Supabase auth cookie) + 12h expiry.
 */

export const TWO_FA_COOKIE_NAME = "sellora_2fa_session";
export const TWO_FA_TTL_SECONDS = 12 * 60 * 60; // 12 hours

function getSigningSecret() {
  return (
    process.env.TOTP_ENCRYPTION_KEY ||
    process.env.TOKEN_ENCRYPTION_KEY ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    ""
  );
}

function bytesToHex(bytes) {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function timingSafeEqualHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function sha256Hex(input) {
  const enc = new TextEncoder();
  const digest = await globalThis.crypto.subtle.digest("SHA-256", enc.encode(input));
  return bytesToHex(new Uint8Array(digest));
}

async function hmacSha256Hex(secret, payload) {
  const enc = new TextEncoder();
  const key = await globalThis.crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await globalThis.crypto.subtle.sign("HMAC", key, enc.encode(payload));
  return bytesToHex(new Uint8Array(sig));
}

/**
 * Extract a deterministic fingerprint for the current browser's Supabase session cookies
 * so a 2FA cookie cannot be replayed across different login sessions.
 */
export async function getSessionFingerprint(cookiesList) {
  const sbCookies = (cookiesList || [])
    .filter((c) => c?.name && c.name.startsWith("sb-") && c.name.includes("auth-token"))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((c) => `${c.name}=${c.value || ""}`)
    .join(";");

  if (!sbCookies) return "nosess";
  const full = await sha256Hex(sbCookies);
  return full.slice(0, 16);
}

/**
 * Mint a signed per-session 2FA cookie value for (userId, sessionFingerprint).
 */
export async function createTwoFactorSessionToken(userId, sessionFingerprint = "nosess") {
  const secret = getSigningSecret();
  if (!secret || !userId) return null;
  const exp = Math.floor(Date.now() / 1000) + TWO_FA_TTL_SECONDS;
  const payload = `${userId}.${sessionFingerprint}.${exp}`;
  const sig = await hmacSha256Hex(secret, payload);
  return `${payload}.${sig}`;
}

/**
 * Verify a per-session 2FA cookie value against the current userId and sessionFingerprint.
 */
export async function verifyTwoFactorSessionToken(token, expectedUserId, expectedFingerprint = "nosess") {
  try {
    const secret = getSigningSecret();
    if (!secret || !token || !expectedUserId) return false;

    const parts = String(token).split(".");
    if (parts.length !== 4) return false;

    const [userId, fp, expStr, sig] = parts;
    if (userId !== expectedUserId) return false;
    if (expectedFingerprint !== "nosess" && fp !== expectedFingerprint) return false;

    const exp = Number(expStr);
    if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;

    const payload = `${userId}.${fp}.${expStr}`;
    const expectedSig = await hmacSha256Hex(secret, payload);
    return timingSafeEqualHex(sig, expectedSig);
  } catch {
    return false;
  }
}

export function getTwoFactorCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: TWO_FA_TTL_SECONDS,
  };
}

export function clearTwoFactorCookie(response) {
  response.cookies.set(TWO_FA_COOKIE_NAME, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
}
