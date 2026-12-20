/**
 * POST /api/comments/[id]/moderate
 *
 * Explicit merchant moderation action: `hide` | `unhide` | `delete`.
 * RBAC: STRICTLY `owner` or `admin` ONLY (`agent` receives 403 Forbidden).
 * Delete requires explicit `{ action: "delete", confirmDelete: true }`.
 * Calls Meta first; only mutates local DB after Meta confirms success.
 */

import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getAuthUser } from "@/lib/auth-helper";
import { resolveEffectiveAccount } from "@/lib/team-auth";
import { decryptToken } from "@/lib/token-encryption";
import {
  setInstagramCommentHidden,
  deleteInstagramComment,
  setFacebookCommentHidden,
  deleteFacebookComment,
} from "@/lib/channels/meta-comments";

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

    const { effectiveAccountId, role } = await resolveEffectiveAccount(user);
    if (!effectiveAccountId) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

    // Server-side RBAC enforcement: moderation is owner/admin ONLY
    if (role !== "owner" && role !== "admin") {
      return NextResponse.json(
        { error: "Only workspace owners and admins can hide, unhide, or delete comments." },
        { status: 403 }
      );
    }

    const { id } = await context.params;
    const body = await request.json().catch(() => null);
    const action = body?.action;

    if (!["hide", "unhide", "delete"].includes(action)) {
      return NextResponse.json({ error: "action must be 'hide', 'unhide', or 'delete'" }, { status: 400 });
    }
    if (action === "delete" && body?.confirmDelete !== true) {
      return NextResponse.json(
        { error: "Explicit confirmation (confirmDelete: true) is required before deleting a comment." },
        { status: 400 }
      );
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
      return NextResponse.json({ error: "Comment is already deleted" }, { status: 409 });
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

    let metaRes;
    if (action === "delete") {
      metaRes =
        comment.channel === "instagram"
          ? await deleteInstagramComment({ commentId: comment.external_comment_id, accessToken })
          : await deleteFacebookComment({ commentId: comment.external_comment_id, accessToken });
    } else {
      const hide = action === "hide";
      metaRes =
        comment.channel === "instagram"
          ? await setInstagramCommentHidden({ commentId: comment.external_comment_id, hide, accessToken })
          : await setFacebookCommentHidden({ commentId: comment.external_comment_id, isHidden: hide, accessToken });
    }

    if (!metaRes.ok) {
      return NextResponse.json(
        {
          error: metaRes.classified?.message || `Failed to ${action} comment on Meta`,
          category: metaRes.classified?.category || "unknown_error",
          requiresReconnect: Boolean(metaRes.classified?.requiresReconnect),
          fbtraceId: metaRes.classified?.fbtraceId || null,
        },
        { status: metaRes.status && metaRes.status >= 400 ? metaRes.status : 502 }
      );
    }

    const nowIso = new Date().toISOString();
    const nowEpoch = Math.floor(Date.now() / 1000);

    if (action === "delete") {
      // Actively null all content, author PII, AI drafts, and metadata in the same transaction
      await db
        .from("social_comments")
        .update({
          is_deleted: true,
          deleted_at: nowIso,
          text: null,
          external_author_id: null,
          author_username: null,
          author_name: null,
          ai_suggested_reply: null,
          ai_suggested_private_reply: null,
          reconcile_status: "none",
          next_reconcile_at: null,
          reconcile_locked_until: null,
          metadata: {},
          updated_at: nowIso,
        })
        .eq("id", comment.id)
        .eq("account_id", effectiveAccountId);
    } else {
      await db
        .from("social_comments")
        .update({
          is_hidden: action === "hide",
          hidden_event_time: Math.max(Number(comment.hidden_event_time || 0), nowEpoch),
          hidden_conflict_unresolved: false,
          updated_at: nowIso,
        })
        .eq("id", comment.id)
        .eq("account_id", effectiveAccountId);
    }

    return NextResponse.json({
      success: true,
      action,
      commentId: comment.id,
    });
  } catch (err) {
    console.error("[API-COMMENTS-MODERATE] Error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
