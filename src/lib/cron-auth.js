import crypto from "crypto";

/**
 * Constant-time verification of an `Authorization: Bearer <secret>` header
 * against an expected cron secret.
 */
export function verifyCronSecretHeader(authHeader, expectedSecret) {
  if (!expectedSecret || !authHeader || !authHeader.startsWith("Bearer ")) {
    return false;
  }
  const provided = authHeader.slice(7).trim();
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expectedSecret, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
