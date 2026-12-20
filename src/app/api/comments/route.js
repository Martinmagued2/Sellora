/**
 * GET /api/comments
 *
 * Authenticated, tenant-scoped list of Instagram & Facebook comments with:
 *  - Lazy expired private-reply lease sweep for the merchant's account
 *  - Attached `social_comment_replies` rows
 *  - Live per-comment private-reply eligibility metadata
 *  - Optional 8-state linked-Page diagnostics (`?includeDiagnostics=1`)
 */

import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getAuthUser } from "@/lib/auth-helper";
import { resolveEffectiveAccount } from "@/lib/team-auth";
import { decryptToken } from "@/lib/token-encryption";
import {
  checkFacebookPrivateReplyEligibility,
  checkInstagramPrivateReplyEligibility,
  inspectLinkedPageDiagnostics,
} from "@/lib/channels/meta-comments";
import { recoverExpiredPrivateReplyLeases } from "@/lib/channels/comment-processor";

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

export async function GET(request) {
  try {
    const user = await getAuthUser(request);
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { effectiveAccountId, role } = await resolveEffectiveAccount(user);
    if (!effectiveAccountId) {
      return NextResponse.json({ error: "Account not found" }, { status: 403 });
    }

    const { searchParams } = new URL(request.url);
    const channel = searchParams.get("channel") || "all"; // all | instagram | facebook
    const filter = searchParams.get("filter") || "all"; // all | unanswered | ai_handled | needs_attention | reconciliation | hidden
    const search = (searchParams.get("search") || "").trim().toLowerCase();
    const includeDiagnostics = searchParams.get("includeDiagnostics") === "1";
    const limit = Math.min(100, Math.max(1, parseInt(searchParams.get("limit") || "50", 10) || 50));

    const db = getSupabase();

    // Lazy safety check: sweep expired `sending` leases into `reconciliation_required`
    await recoverExpiredPrivateReplyLeases({ accountId: effectiveAccountId, limit: 25, dbClient: db });

    // Fetch channel token presence for eligibility + optional diagnostics
    const { data: acct } = await db
      .from("accounts")
      .select("instagram_account_id, instagram_page_id, instagram_access_token, instagram_handle, facebook_page_id, facebook_access_token")
      .eq("id", effectiveAccountId)
      .maybeSingle();

    const hasIgToken = Boolean(acct?.instagram_access_token);
    const hasFbToken = Boolean(acct?.facebook_access_token);

    let query = db
      .from("social_comments")
      .select("*")
      .eq("account_id", effectiveAccountId)
      .eq("is_deleted", false)
      .order("created_at", { ascending: false })
      .limit(limit);

    if (channel === "instagram" || channel === "facebook") {
      query = query.eq("channel", channel);
    }
    if (filter === "unanswered") {
      query = query.eq("reply_status", "unanswered");
    } else if (filter === "ai_handled") {
      query = query.eq("automation_status", "auto_replied");
    } else if (filter === "needs_attention") {
      query = query.in("automation_status", ["escalated", "pending_approval", "failed"]);
    } else if (filter === "reconciliation") {
      query = query.eq("private_reply_state", "reconciliation_required");
    } else if (filter === "hidden") {
      query = query.eq("is_hidden", true);
    }

    const { data: rows, error } = await query;
    if (error) {
      if (error.code === "42P01" || error.message?.includes("social_comments")) {
        return NextResponse.json({
          comments: [],
          role,
          migrationPending: true,
          diagnostics: null,
        });
      }
      return NextResponse.json({ error: "Failed to load comments" }, { status: 500 });
    }

    const commentIds = (rows || []).map((r) => r.id);
    const repliesByCommentId = new Map();
    if (commentIds.length > 0) {
      const { data: replies } = await db
        .from("social_comment_replies")
        .select("*")
        .eq("account_id", effectiveAccountId)
        .in("comment_id", commentIds)
        .order("created_at", { ascending: true });

      for (const rep of replies || []) {
        if (!repliesByCommentId.has(rep.comment_id)) {
          repliesByCommentId.set(rep.comment_id, []);
        }
        repliesByCommentId.get(rep.comment_id).push(rep);
      }
    }

    let comments = (rows || []).map((c) => {
      const eligibility =
        c.channel === "facebook"
          ? checkFacebookPrivateReplyEligibility(c, { hasAccessToken: hasFbToken })
          : checkInstagramPrivateReplyEligibility(c, { hasAccessToken: hasIgToken });

      return {
        ...c,
        replies: repliesByCommentId.get(c.id) || [],
        private_reply_eligibility: eligibility,
      };
    });

    if (search) {
      comments = comments.filter(
        (c) =>
          (c.text || "").toLowerCase().includes(search) ||
          (c.author_username || "").toLowerCase().includes(search) ||
          (c.author_name || "").toLowerCase().includes(search) ||
          (c.ai_classification || "").toLowerCase().includes(search)
      );
    }

    let diagnostics = null;
    if (includeDiagnostics) {
      const igId = acct?.instagram_account_id || acct?.instagram_page_id || null;
      const fbToken = acct?.facebook_access_token ? decryptToken(acct.facebook_access_token) : null;
      const hasReceivedIgComment = comments.some((c) => c.channel === "instagram");
      diagnostics = await inspectLinkedPageDiagnostics({
        instagramAccountId: igId,
        hasInstagramToken: hasIgToken,
        facebookPageId: acct?.facebook_page_id || null,
        facebookAccessToken: fbToken,
        hasReceivedIgComment,
      });
    }

    return NextResponse.json({
      comments,
      role,
      canModerate: role === "owner" || role === "admin",
      canReconcile: role === "owner" || role === "admin",
      igPrivateRepliesEnabled: process.env.ENABLE_INSTAGRAM_PRIVATE_REPLIES === "true",
      commentsOAuthEnabled: process.env.ENABLE_META_COMMENTS_OAUTH === "true",
      diagnostics,
    });
  } catch (err) {
    console.error("[API-COMMENTS] GET error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
