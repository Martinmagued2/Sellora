/**
 * POST /api/comments/[id]/private-reply
 *
 * Sends a single eligible Private Reply (Comment-to-DM / Comment-to-Messenger)
 * using the atomic claim/lease/fencing state machine (`executePrivateReplyWithLease`).
 *
 * - Facebook: Fetches live `can_reply_privately` from Meta before claiming.
 * - Instagram: Gated behind ENABLE_INSTAGRAM_PRIVATE_REPLIES=true until Q1 is verified live.
 * - Live comments: Only allowed via explicit merchant `confirmLiveAttempt: true` (never auto-retried).
 */

import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getAuthUser } from "@/lib/auth-helper";
import { resolveEffectiveAccount } from "@/lib/team-auth";
import { decryptToken } from "@/lib/token-encryption";
import {
  getFacebookComment,
  checkFacebookPrivateReplyEligibility,
  checkInstagramPrivateReplyEligibility,
} from "@/lib/channels/meta-comments";
import { executePrivateReplyWithLease } from "@/lib/channels/comment-processor";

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
    const confirmLiveAttempt = Boolean(body?.confirmLiveAttempt);

    if (!message || message.length > 1000) {
      return NextResponse.json({ error: "Private reply message is required (max 1000 characters)" }, { status: 400 });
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

    // Platform-specific live eligibility verification (never trust a cached UI flag alone)
    let apiCanReplyPrivately = null;
    if (comment.channel === "facebook") {
      const liveCheck = await getFacebookComment({
        commentId: comment.external_comment_id,
        accessToken,
      });
      if (liveCheck.ok && typeof liveCheck.data?.can_reply_privately === "boolean") {
        apiCanReplyPrivately = liveCheck.data.can_reply_privately;
      }
    }

    const eligibility =
      comment.channel === "facebook"
        ? checkFacebookPrivateReplyEligibility(comment, {
            hasAccessToken: true,
            apiCanReplyPrivately,
          })
        : checkInstagramPrivateReplyEligibility(comment, { hasAccessToken: true });

    const allowManualLive =
      eligibility.reason === "live_comment_eligibility_unknown" && confirmLiveAttempt;

    if (!eligibility.eligible && !allowManualLive) {
      return NextResponse.json(
        {
          error: eligibility.label || "Comment is not eligible for a private reply",
          reason: eligibility.reason,
        },
        { status: 409 }
      );
    }

    const result = await executePrivateReplyWithLease({
      accountId: effectiveAccountId,
      comment,
      message,
      accessToken,
      dbClient: db,
    });

    if (!result.ok) {
      return NextResponse.json(
        {
          error: result.error,
          state: result.state || comment.private_reply_state,
          requiresReconnect: Boolean(result.classified?.requiresReconnect),
          category: result.classified?.category || null,
          fbtraceId: result.classified?.fbtraceId || null,
        },
        { status: result.conflict ? 409 : 502 }
      );
    }

    return NextResponse.json({
      success: true,
      state: "sent",
      messageId: result.messageId,
      recipientId: result.recipientId,
    });
  } catch (err) {
    console.error("[API-COMMENTS-PRIVATE-REPLY] Error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
