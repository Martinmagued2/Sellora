/**
 * Atomic Webhook Event Claiming, Processing Leases, Exponential Backoff & DLQ (W3)
 *
 * Prevents duplicate webhook execution across Meta/Shopify/Telegram retries,
 * concurrent serverless invocations, and crashed workers.
 */

import crypto from "crypto";
import { createClient } from "@supabase/supabase-js";

let _admin = null;
function getAdminClient() {
  if (!_admin && process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY) {
    _admin = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.SUPABASE_SERVICE_ROLE_KEY
    );
  }
  return _admin;
}

/**
 * Compute deterministic backoff delay in seconds: 30s, 60s, 120s, 240s, capped at 900s.
 */
export function computeBackoffSeconds(attempts) {
  const safeAttempts = Math.max(1, Number(attempts) || 1);
  return Math.min(900, 30 * Math.pow(2, safeAttempts - 1));
}

/**
 * Atomically claim an inbound webhook event with a processing lease.
 * Returns:
 *   { claimed: true, eventId, attempts, maxAttempts } — caller owns the lease and should process
 *   { claimed: false, reason: "already_claimed_or_completed" } — caller should ACK 200 and skip
 *   { claimed: true, eventId: null, bypassed: true } — DB not configured / migration pending
 */
export async function claimWebhookEvent({
  provider,
  externalEventId,
  accountId = null,
  payload = {},
  workerId = `worker-${crypto.randomBytes(6).toString("hex")}`,
  leaseSeconds = 60,
  dbClient = null,
}) {
  if (!provider || !externalEventId) {
    throw new Error("provider and externalEventId are required to claim a webhook event");
  }

  const db = dbClient || getAdminClient();
  if (!db) {
    return { claimed: true, eventId: null, bypassed: true };
  }

  const { data, error } = await db.rpc("claim_webhook_event", {
    p_provider: String(provider),
    p_external_event_id: String(externalEventId),
    p_account_id: accountId || null,
    p_payload: payload || {},
    p_worker_id: workerId,
    p_lease_seconds: leaseSeconds,
  });

  if (error) {
    // If migration 079 has not been applied yet, do not drop live customer messages;
    // log prominently so ops applies 079_core_foundations.sql.
    if (error.code === "PGRST202" || error.message?.includes("claim_webhook_event")) {
      console.warn("[WEBHOOK-CLAIM] RPC claim_webhook_event not found — apply migration 079_core_foundations.sql");
      return { claimed: true, eventId: null, bypassed: true };
    }
    throw error;
  }

  const row = Array.isArray(data) ? data[0] : data;
  if (!row || !row.id) {
    return { claimed: false, reason: "already_claimed_or_completed" };
  }

  return {
    claimed: true,
    eventId: row.id,
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
  };
}

/**
 * Mark a leased webhook event as completed and release the lease.
 */
export async function completeWebhookEvent(eventId, dbClient = null) {
  if (!eventId) return { ok: true };
  const db = dbClient || getAdminClient();
  if (!db) return { ok: true };

  const { error } = await db
    .from("webhook_events")
    .update({
      status: "completed",
      locked_by: null,
      lease_expires_at: null,
      processed_at: new Date().toISOString(),
      last_error: null,
    })
    .eq("id", eventId);

  if (error) {
    console.error("[WEBHOOK-CLAIM] Failed to complete event:", error.message);
    return { ok: false, error: error.message };
  }
  return { ok: true };
}

/**
 * Mark a leased webhook event as failed with exponential backoff, or dead_letter
 * once attempts >= max_attempts.
 */
export async function failWebhookEvent(eventId, errorMessage, { attempts = 1, maxAttempts = 5 } = {}, dbClient = null) {
  if (!eventId) return { status: "skipped" };
  const db = dbClient || getAdminClient();
  if (!db) return { status: "skipped" };

  const isDeadLetter = attempts >= maxAttempts;
  const backoffSec = computeBackoffSeconds(attempts);
  const nextRetryAt = isDeadLetter ? null : new Date(Date.now() + backoffSec * 1000).toISOString();
  const nextStatus = isDeadLetter ? "dead_letter" : "failed";

  const { error } = await db
    .from("webhook_events")
    .update({
      status: nextStatus,
      locked_by: null,
      lease_expires_at: null,
      next_retry_at: nextRetryAt,
      last_error: String(errorMessage || "Unknown error").slice(0, 1000),
    })
    .eq("id", eventId);

  if (error) {
    console.error("[WEBHOOK-CLAIM] Failed to record failure:", error.message);
  }

  return { status: nextStatus, nextRetryAt, backoffSec };
}

/**
 * Reset a failed or dead_letter webhook event so it can be safely replayed.
 * Enforces workspace ownership (account_id).
 */
export async function resetWebhookEventForReplay(eventId, accountId, dbClient = null) {
  const db = dbClient || getAdminClient();
  if (!db) throw new Error("Database not configured");

  const { data, error } = await db
    .from("webhook_events")
    .update({
      status: "pending",
      attempts: 0,
      locked_by: null,
      lease_expires_at: null,
      next_retry_at: null,
      last_error: null,
    })
    .eq("id", eventId)
    .eq("account_id", accountId)
    .in("status", ["failed", "dead_letter"])
    .select("id, provider, external_event_id, payload")
    .maybeSingle();

  if (error) throw error;
  return data;
}
