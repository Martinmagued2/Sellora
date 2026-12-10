/**
 * Zero-dependency Upstash QStash HTTP Queue Client & Signature Verifier (W3)
 *
 * Uses native fetch + Node crypto (no external SDK dependency required).
 * Supports delayed jobs, deduplication IDs, retries, and dual-key rotation verification.
 */

import crypto from "crypto";

const QSTASH_BASE_URL = process.env.QSTASH_URL || "https://qstash.upstash.io";

export function isQStashConfigured() {
  return Boolean(process.env.QSTASH_TOKEN);
}

function base64UrlToBuffer(str) {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((str.length + 3) % 4);
  return Buffer.from(padded, "base64");
}

function verifyJwtWithKey(token, signingKey, expectedBodyHash) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) return false;
  const [headerB64, payloadB64, sigB64] = parts;

  const expectedSig = crypto
    .createHmac("sha256", signingKey)
    .update(`${headerB64}.${payloadB64}`)
    .digest();
  const actualSig = base64UrlToBuffer(sigB64);

  if (expectedSig.length !== actualSig.length) return false;
  if (!crypto.timingSafeEqual(expectedSig, actualSig)) return false;

  let payload;
  try {
    payload = JSON.parse(base64UrlToBuffer(payloadB64).toString("utf8"));
  } catch {
    return false;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (payload.exp && nowSec > payload.exp) return false;
  if (payload.nbf && nowSec < payload.nbf) return false;

  if (payload.body && expectedBodyHash) {
    const expectedB64 = expectedBodyHash;
    const actualB64 = String(payload.body).replace(/=+$/, "");
    const normExpected = expectedB64.replace(/=+$/, "");
    if (actualB64 !== normExpected) return false;
  }

  return true;
}

/**
 * Verify an inbound Upstash-Signature JWT header against CURRENT and NEXT signing keys.
 */
export function verifyQStashSignature({ signature, rawBody, currentKey, nextKey }) {
  if (!signature) return false;
  const keys = [
    currentKey ?? process.env.QSTASH_CURRENT_SIGNING_KEY,
    nextKey ?? process.env.QSTASH_NEXT_SIGNING_KEY,
  ].filter(Boolean);

  if (keys.length === 0) return false;

  const bodyHash = crypto
    .createHash("sha256")
    .update(rawBody || "")
    .digest("base64url");

  return keys.some((key) => verifyJwtWithKey(signature, key, bodyHash));
}

/**
 * Publish a durable asynchronous job to Upstash QStash.
 * Falls back cleanly with { queued: false, reason: "qstash_not_configured" } when
 * QSTASH_TOKEN is absent (e.g., local dev without Upstash credentials).
 */
export async function publishJob({
  path,
  body = {},
  delaySeconds = 0,
  dedupId = null,
  retries = 3,
  appUrl = null,
}) {
  if (!process.env.QSTASH_TOKEN) {
    return { queued: false, reason: "qstash_not_configured" };
  }

  const base = (appUrl || process.env.NEXT_PUBLIC_APP_URL || "https://sellorachat.com").replace(/\/$/, "");
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  const destination = `${base}${cleanPath}`;

  const headers = {
    Authorization: `Bearer ${process.env.QSTASH_TOKEN}`,
    "Content-Type": "application/json",
    "Upstash-Retries": String(Math.max(0, Math.min(5, retries))),
  };

  if (delaySeconds > 0) {
    headers["Upstash-Delay"] = `${Math.round(delaySeconds)}s`;
  }
  if (dedupId) {
    headers["Upstash-Deduplication-Id"] = String(dedupId).slice(0, 128);
  }

  const res = await fetch(`${QSTASH_BASE_URL}/v2/publish/${encodeURIComponent(destination)}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `QStash publish failed (${res.status})`);
  }

  return { queued: true, messageId: data.messageId || null };
}
