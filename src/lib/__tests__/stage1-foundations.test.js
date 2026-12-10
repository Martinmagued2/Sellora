import { describe, it, expect, vi } from "vitest";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { verifyQStashSignature } from "@/lib/queue/qstash";
import { computeBackoffSeconds, claimWebhookEvent, failWebhookEvent } from "@/lib/webhooks/event-claim";

function walkJsFiles(dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkJsFiles(full));
    } else if (entry.isFile() && /\.(js|mjs)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

function signTestQStashJwt(bodyStr, secret, { expOffsetSec = 300 } = {}) {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const bodyHash = crypto.createHash("sha256").update(bodyStr).digest("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      iss: "Upstash",
      body: bodyHash,
      exp: Math.floor(Date.now() / 1000) + expOffsetSec,
      nbf: Math.floor(Date.now() / 1000) - 10,
    })
  ).toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${sig}`;
}

describe("Stage 1 — W2 Next.js 16 Dynamic Route Hygiene", () => {
  it("has zero dynamic API routes accessing unawaited params.<prop>", () => {
    const apiRoot = path.resolve(process.cwd(), "src/app/api");
    const dynamicRoutes = walkJsFiles(apiRoot).filter(
      (f) => f.endsWith("route.js") && f.includes("[")
    );
    expect(dynamicRoutes.length).toBeGreaterThan(10);

    const violations = [];
    for (const file of dynamicRoutes) {
      const content = fs.readFileSync(file, "utf8");
      const lines = content.split(/\r?\n/);
      lines.forEach((line, idx) => {
        if (/\bparams\.[a-zA-Z0-9_]+/.test(line) && !line.includes("searchParams")) {
          violations.push(`${path.relative(process.cwd(), file)}:${idx + 1}: ${line.trim()}`);
        }
      });
    }
    expect(violations).toEqual([]);
  });
});

describe("Stage 1 — W1 Paymob Zero-Runtime Removal", () => {
  it("contains zero Paymob references in active runtime code (lib, api, dashboard, checkout, next.config)", () => {
    const runtimeDirs = [
      path.resolve(process.cwd(), "src/lib"),
      path.resolve(process.cwd(), "src/app/api"),
      path.resolve(process.cwd(), "src/app/dashboard"),
      path.resolve(process.cwd(), "src/app/checkout"),
    ];
    const files = [
      ...runtimeDirs.flatMap(walkJsFiles).filter((f) => !f.includes("__tests__")),
      path.resolve(process.cwd(), "next.config.mjs"),
    ];

    const hits = [];
    for (const file of files) {
      const content = fs.readFileSync(file, "utf8");
      if (/paymob/i.test(content)) {
        hits.push(path.relative(process.cwd(), file));
      }
    }
    expect(hits).toEqual([]);
  });
});

describe("Stage 1 — W3 QStash Signature Verification", () => {
  const currentKey = "sig_current_secret_key_123";
  const nextKey = "sig_next_secret_key_456";

  it("verifies valid JWT signed with currentKey and matching body hash", () => {
    const rawBody = JSON.stringify({ eventId: "evt_1" });
    const token = signTestQStashJwt(rawBody, currentKey);
    expect(verifyQStashSignature({ signature: token, rawBody, currentKey, nextKey })).toBe(true);
  });

  it("supports zero-downtime key rotation via nextKey", () => {
    const rawBody = JSON.stringify({ eventId: "evt_2" });
    const token = signTestQStashJwt(rawBody, nextKey);
    expect(verifyQStashSignature({ signature: token, rawBody, currentKey, nextKey })).toBe(true);
  });

  it("rejects tampered body, expired token, or missing signature", () => {
    const rawBody = JSON.stringify({ eventId: "evt_3" });
    const token = signTestQStashJwt(rawBody, currentKey);
    expect(verifyQStashSignature({ signature: token, rawBody: '{"eventId":"tampered"}', currentKey, nextKey })).toBe(false);

    const expired = signTestQStashJwt(rawBody, currentKey, { expOffsetSec: -60 });
    expect(verifyQStashSignature({ signature: expired, rawBody, currentKey, nextKey })).toBe(false);
    expect(verifyQStashSignature({ signature: null, rawBody, currentKey, nextKey })).toBe(false);
  });
});

describe("Stage 1 — W3 Atomic Webhook Claiming & DLQ Backoff", () => {
  it("computes exponential backoff capped at 900s", () => {
    expect(computeBackoffSeconds(1)).toBe(30);
    expect(computeBackoffSeconds(2)).toBe(60);
    expect(computeBackoffSeconds(3)).toBe(120);
    expect(computeBackoffSeconds(10)).toBe(900);
  });

  it("returns claimed=false when RPC yields empty set (duplicate/active lease)", async () => {
    const mockDb = { rpc: vi.fn().mockResolvedValue({ data: [], error: null }) };
    const res = await claimWebhookEvent({
      provider: "whatsapp",
      externalEventId: "wamid.dup1",
      accountId: "acc-1",
      payload: { text: "hi" },
      dbClient: mockDb,
    });
    expect(res.claimed).toBe(false);
    expect(res.reason).toBe("already_claimed_or_completed");
  });

  it("transitions to failed with nextRetryAt before maxAttempts and dead_letter at maxAttempts", async () => {
    const updateSpy = vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValue({ error: null }) });
    const mockDb = { from: vi.fn().mockReturnValue({ update: updateSpy }) };

    const retryRes = await failWebhookEvent("evt-1", "Meta 503", { attempts: 2, maxAttempts: 5 }, mockDb);
    expect(retryRes.status).toBe("failed");
    expect(retryRes.backoffSec).toBe(60);
    expect(retryRes.nextRetryAt).toBeTruthy();

    const dlqRes = await failWebhookEvent("evt-1", "Meta 503", { attempts: 5, maxAttempts: 5 }, mockDb);
    expect(dlqRes.status).toBe("dead_letter");
    expect(dlqRes.nextRetryAt).toBeNull();
  });
});
