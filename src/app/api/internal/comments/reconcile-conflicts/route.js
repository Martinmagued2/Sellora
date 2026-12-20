/**
 * POST /api/internal/comments/reconcile-conflicts
 *
 * External scheduler endpoint designed for cron-job.org (NOT Vercel Cron).
 * - Authenticates strictly via `Authorization: Bearer ${CRON_COMMENTS_SECRET}`
 *   with constant-time comparison.
 * - Processes a bounded batch (max 25 rows) of equal-timestamp comment conflicts
 *   using a 5-minute `reconcile_locked_until` lock to prevent overlapping workers.
 * - Enforces max 5 bounded retry attempts with exponential backoff
 *   (5m -> 15m -> 1h -> 4h -> 24h) before transitioning to `exhausted`.
 */

import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { decryptToken } from "@/lib/token-encryption";
import { getFacebookComment, getInstagramComment } from "@/lib/channels/meta-comments";
import { verifyCronSecretHeader } from "../recover-leases/route";

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    _supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.SUPABASE_SERVICE_ROLE_KEY
    );
  }
  return _supabase;
}

const BACKOFF_MINUTES = [5, 15, 60, 240, 1440];
const MAX_ATTEMPTS = 5;

export async function POST(request) {
  const expected = process.env.CRON_COMMENTS_SECRET || "";
  const authHeader = request.headers.get("authorization") || "";

  if (!verifyCronSecretHeader(authHeader, expected)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const db = getSupabase();
    const now = new Date();
    const nowIso = now.toISOString();
    const lockUntilIso = new Date(now.getTime() + 5 * 60 * 1000).toISOString();

    // Find due pending conflicts not currently locked by another worker
    const { data: candidates, error } = await db
      .from("social_comments")
      .select("id, account_id, channel, external_comment_id, reconcile_attempts, text_conflict_unresolved, hidden_conflict_unresolved")
      .eq("reconcile_status", "pending")
      .eq("is_deleted", false)
      .lte("next_reconcile_at", nowIso)
      .or(`reconcile_locked_until.is.null,reconcile_locked_until.lt.${nowIso}`)
      .order("next_reconcile_at", { ascending: true })
      .limit(25);

    if (error) {
      return NextResponse.json({ error: "Failed to query conflict queue" }, { status: 500 });
    }

    let resolved = 0;
    let rescheduled = 0;
    let exhausted = 0;

    for (const row of candidates || []) {
      // Acquire worker lock atomically
      const { data: locked } = await db
        .from("social_comments")
        .update({
          reconcile_status: "in_progress",
          reconcile_locked_until: lockUntilIso,
          last_reconcile_attempt_at: nowIso,
        })
        .eq("id", row.id)
        .eq("reconcile_status", "pending")
        .select("id")
        .maybeSingle();

      if (!locked) continue;

      const { data: acct } = await db
        .from("accounts")
        .select("instagram_access_token, facebook_access_token")
        .eq("id", row.account_id)
        .maybeSingle();

      const rawToken =
        row.channel === "instagram" ? acct?.instagram_access_token : acct?.facebook_access_token;
      const accessToken = rawToken ? decryptToken(rawToken) : null;

      let metaRes = null;
      if (accessToken) {
        metaRes =
          row.channel === "facebook"
            ? await getFacebookComment({ commentId: row.external_comment_id, accessToken })
            : await getInstagramComment({ commentId: row.external_comment_id, accessToken });
      }

      if (metaRes?.ok && metaRes.data) {
        const canonicalText = metaRes.data.message ?? metaRes.data.text ?? null;
        const canonicalHidden =
          typeof metaRes.data.is_hidden === "boolean"
            ? metaRes.data.is_hidden
            : typeof metaRes.data.hidden === "boolean"
            ? metaRes.data.hidden
            : null;

        const updates = {
          reconcile_status: "resolved",
          reconcile_locked_until: null,
          next_reconcile_at: null,
          text_conflict_unresolved: false,
          hidden_conflict_unresolved: false,
          last_reconcile_error: null,
          updated_at: new Date().toISOString(),
        };
        if (row.text_conflict_unresolved && canonicalText !== null) updates.text = canonicalText;
        if (row.hidden_conflict_unresolved && canonicalHidden !== null) updates.is_hidden = canonicalHidden;

        await db
          .from("social_comments")
          .update(updates)
          .eq("id", row.id)
          .eq("account_id", row.account_id)
          .eq("is_deleted", false);
        resolved++;
      } else {
        const nextAttempts = Math.min(MAX_ATTEMPTS, Number(row.reconcile_attempts || 0) + 1);
        const isExhausted = nextAttempts >= MAX_ATTEMPTS;
        const backoffMins = BACKOFF_MINUTES[Math.min(nextAttempts - 1, BACKOFF_MINUTES.length - 1)];

        await db
          .from("social_comments")
          .update({
            reconcile_status: isExhausted ? "exhausted" : "pending",
            reconcile_attempts: nextAttempts,
            next_reconcile_at: isExhausted ? null : new Date(Date.now() + backoffMins * 60 * 1000).toISOString(),
            reconcile_locked_until: null,
            last_reconcile_error: metaRes?.classified?.message || "Missing token or Meta fetch failed",
            updated_at: new Date().toISOString(),
          })
          .eq("id", row.id)
          .eq("account_id", row.account_id);

        if (isExhausted) exhausted++;
        else rescheduled++;
      }
    }

    return NextResponse.json({
      ok: true,
      processed: (candidates || []).length,
      resolved,
      rescheduled,
      exhausted,
      executedAt: new Date().toISOString(),
    });
  } catch (err) {
    console.error("[CRON-RECONCILE-CONFLICTS] Error:", err.message);
    return NextResponse.json({ error: "Conflict reconciliation failed" }, { status: 500 });
  }
}
