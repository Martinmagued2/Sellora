/**
 * POST /api/comments/[id]/reconcile
 *
 * Owner/Admin-only reconciliation workflow for ambiguous private-reply outcomes
 * (`private_reply_state === 'reconciliation_required'`).
 *
 * - Derives `actor_user_id` strictly from authenticated server-side `user.id`.
 * - Invalidates any stale `private_reply_claim_token`.
 * - Appends an immutable audit row to `social_comment_reconciliations`.
 * - Enforces structured `reason_code` + length limits (reason <= 300, evidence <= 500).
 */

import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getAuthUser } from "@/lib/auth-helper";
import { resolveEffectiveAccount } from "@/lib/team-auth";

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

const VALID_ACTIONS = ["mark_sent", "mark_not_sent", "remain_unresolved"];
const VALID_REASON_CODES = [
  "meta_inbox_verified",
  "customer_confirmed_receipt",
  "meta_error_confirmed_non_delivery",
  "unable_to_verify",
  "other",
];

export async function POST(request, context) {
  try {
    const user = await getAuthUser(request);
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { effectiveAccountId, role } = await resolveEffectiveAccount(user);
    if (!effectiveAccountId) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

    if (role !== "owner" && role !== "admin") {
      return NextResponse.json(
        { error: "Only workspace owners and admins can reconcile ambiguous private replies." },
        { status: 403 }
      );
    }

    const { id } = await context.params;
    const body = await request.json().catch(() => null);
    const action = body?.action;
    const reasonCode = body?.reasonCode || "other";
    const reason = String(body?.reason || "").trim();
    const evidence = body?.evidence ? String(body.evidence).trim() : null;
    const recoveredMessageId = body?.recoveredMessageId ? String(body.recoveredMessageId).trim() : null;

    if (!VALID_ACTIONS.includes(action)) {
      return NextResponse.json({ error: "Invalid reconciliation action" }, { status: 400 });
    }
    if (!VALID_REASON_CODES.includes(reasonCode)) {
      return NextResponse.json({ error: "Invalid reasonCode" }, { status: 400 });
    }
    if (!reason || reason.length > 300) {
      return NextResponse.json({ error: "Reason is required (max 300 characters; do not paste customer PII)" }, { status: 400 });
    }
    if (evidence && evidence.length > 500) {
      return NextResponse.json({ error: "Evidence must be 500 characters or fewer" }, { status: 400 });
    }
    if (body?.confirmed !== true) {
      return NextResponse.json({ error: "Explicit confirmation (confirmed: true) is required" }, { status: 400 });
    }

    const db = getSupabase();
    const { data: comment } = await db
      .from("social_comments")
      .select("id, account_id, channel, external_comment_id, private_reply_state, private_reply_sent_at, private_reply_message_id")
      .eq("id", id)
      .eq("account_id", effectiveAccountId)
      .maybeSingle();

    if (!comment) {
      return NextResponse.json({ error: "Comment not found" }, { status: 404 });
    }

    const previousState = comment.private_reply_state;
    if (previousState !== "reconciliation_required" && previousState !== "sending") {
      return NextResponse.json(
        { error: `Comment is in state '${previousState}' and does not require reconciliation.` },
        { status: 409 }
      );
    }

    const newState =
      action === "mark_sent"
        ? "sent"
        : action === "mark_not_sent"
        ? "not_sent"
        : "reconciliation_required";

    const nowIso = new Date().toISOString();

    // 1. Update comment state & invalidate any stale worker claim token
    const updatePayload = {
      private_reply_state: newState,
      private_reply_claim_token: null,
      private_reply_lease_expires_at: null,
      private_reply_error: newState === "sent" ? null : reason,
      updated_at: nowIso,
    };
    if (newState === "sent") {
      updatePayload.private_reply_sent_at = comment.private_reply_sent_at || nowIso;
      if (recoveredMessageId) updatePayload.private_reply_message_id = recoveredMessageId;
    } else if (newState === "not_sent") {
      updatePayload.private_reply_sent_at = null;
      updatePayload.private_reply_message_id = null;
    }

    const { error: updErr } = await db
      .from("social_comments")
      .update(updatePayload)
      .eq("id", comment.id)
      .eq("account_id", effectiveAccountId);

    if (updErr) {
      return NextResponse.json({ error: "Failed to update comment reconciliation state" }, { status: 500 });
    }

    // 2. Append immutable audit record (actor_user_id derived strictly from server-side user.id)
    const { data: auditRow, error: auditErr } = await db
      .from("social_comment_reconciliations")
      .insert({
        account_id: effectiveAccountId,
        comment_id: comment.id,
        channel: comment.channel,
        external_comment_id: comment.external_comment_id,
        actor_user_id: user.id,
        action,
        previous_state: previousState,
        new_state: newState,
        reason_code: reasonCode,
        reason,
        evidence,
        recovered_message_id: recoveredMessageId,
      })
      .select("*")
      .single();

    if (auditErr) {
      console.error("[API-COMMENTS-RECONCILE] Audit insert error:", auditErr.message);
    }

    return NextResponse.json({
      success: true,
      previousState,
      newState,
      audit: auditRow || null,
    });
  } catch (err) {
    console.error("[API-COMMENTS-RECONCILE] Error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
