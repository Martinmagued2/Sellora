/**
 * POST /api/comments/[id]/reply
 *
 * Publishes a public reply to an Instagram or Facebook Page comment.
 * Allowed roles: owner, admin, agent (strictly scoped to effectiveAccountId).
 * Calls Meta Graph API v25.0 first; only records `sent` after Meta confirms a reply ID.
 */

import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getAuthUser } from "@/lib/auth-helper";
import { resolveEffectiveAccount } from "@/lib/team-auth";
import { decryptToken } from "@/lib/token-encryption";
import { replyToInstagramComment, replyToFacebookComment } from "@/lib/channels/meta-comments";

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

export async function POST(request, context) {
  try {
    const user = await getAuthUser(request);
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { effectiveAccountId } = await resolveEffectiveAccount(user);
    if (!effectiveAccountId) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

    const { id } = await context.params;
    const body = await request.json().catch(() => null);
    const message = String(body?.message || "").trim();
    const replySource = body?.approvedAiDraft ? "sellora_ai_approved" : "merchant_manual";

    if (!message || message.length > 1000) {
      return NextResponse.json({ error: "Reply message is required (max 1000 characters)" }, { status: 400 });
    }

    const db = getSupabase();
    const { data: comment } = await db
      .from("social_comments")
      .select("*")
      .eq("id", id)
      .eq("account_id", effectiveAccountId)
      .maybeSingle();

    if (!comment) {
      return NextResponse.json({ error: "Comment not found" }, { status: 404 });
    }
    if (comment.is_deleted) {
      return NextResponse.json({ error: "Cannot reply to a deleted comment" }, { status: 409 });
    }
    if (comment.channel === "instagram" && comment.is_hidden) {
      return NextResponse.json(
        { error: "Instagram does not allow replying to hidden comments. Unhide the comment first." },
        { status: 409 }
      );
    }

    const { data: acct } = await db
      .from("accounts")
      .select("instagram_access_token, facebook_access_token")
      .eq("id", effectiveAccountId)
      .maybeSingle();

    const rawToken =
      comment.channel === "instagram" ? acct?.instagram_access_token : acct?.facebook_access_token;
    const accessToken = rawToken ? decryptToken(rawToken) : null;

    if (!accessToken) {
      return NextResponse.json(
        { error: `No ${comment.channel} access token found. Please reconnect in Settings.`, requiresReconnect: true },
        { status: 400 }
      );
    }

    // Instagram replies target top-level comment; Facebook replies target the exact comment
    const targetCommentId =
      comment.channel === "instagram"
        ? comment.external_parent_comment_id || comment.external_comment_id
        : comment.external_comment_id;

    const metaRes =
      comment.channel === "instagram"
        ? await replyToInstagramComment({ commentId: targetCommentId, message, accessToken })
        : await replyToFacebookComment({ commentId: targetCommentId, message, accessToken });

    if (!metaRes.ok || !metaRes.data?.id) {
      await db
        .from("social_comments")
        .update({
          reply_status: "failed",
          delivery_error: metaRes.classified?.message || "Meta reply failed",
          updated_at: new Date().toISOString(),
        })
        .eq("id", comment.id)
        .eq("account_id", effectiveAccountId);

      return NextResponse.json(
        {
          error: metaRes.classified?.message || "Failed to publish public reply",
          category: metaRes.classified?.category || "unknown_error",
          requiresReconnect: Boolean(metaRes.classified?.requiresReconnect),
          fbtraceId: metaRes.classified?.fbtraceId || null,
        },
        { status: metaRes.status && metaRes.status >= 400 ? metaRes.status : 502 }
      );
    }

    const nowIso = new Date().toISOString();
    const externalReplyId = String(metaRes.data.id);

    // Reconcile idempotently in case Meta's own-reply webhook arrived before this API response
    const { data: savedReply } = await db
      .from("social_comment_replies")
      .upsert(
        {
          account_id: effectiveAccountId,
          comment_id: comment.id,
          channel: comment.channel,
          external_reply_id: externalReplyId,
          external_parent_comment_id: targetCommentId,
          reply_source: replySource,
          actor_user_id: user.id,
          text: message,
          delivery_status: "sent",
          delivery_error: null,
          platform_response: { id: externalReplyId },
          sent_at: nowIso,
          updated_at: nowIso,
        },
        { onConflict: "account_id,channel,external_reply_id" }
      )
      .select("*")
      .single();

    await db
      .from("social_comments")
      .update({
        reply_status: "replied",
        automation_status: replySource === "sellora_ai_approved" ? "auto_replied" : comment.automation_status,
        delivery_error: null,
        updated_at: nowIso,
      })
      .eq("id", comment.id)
      .eq("account_id", effectiveAccountId);

    return NextResponse.json({
      success: true,
      reply: savedReply,
      externalReplyId,
    });
  } catch (err) {
    console.error("[API-COMMENTS-REPLY] Error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
