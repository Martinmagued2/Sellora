/**
 * Meta Graph API v25.0 — Instagram & Facebook Page Comment Management Client
 *
 * Strictly isolated from existing DM sending (`src/lib/channels/meta.js`).
 * - Base host: https://graph.facebook.com/v25.0 (matches existing Sellora Meta integration)
 * - Explicit AbortController timeout (default 15s) on every outbound request
 * - Zero automatic retries on Private Reply sends (prevents duplicate DMs)
 * - Structured Meta error classification capturing HTTP status, code, subcode, fbtrace_id
 * - Separate Instagram & Facebook Private Reply eligibility evaluators
 * - Page-only subscription diagnostics (`GET /{pageId}/subscribed_apps`)
 */

import crypto from "crypto";

export const META_COMMENTS_GRAPH_VERSION = "v25.0";
export const META_COMMENTS_GRAPH_BASE = `https://graph.facebook.com/${META_COMMENTS_GRAPH_VERSION}`;
export const META_COMMENT_HTTP_TIMEOUT_MS = Number(process.env.META_COMMENT_HTTP_TIMEOUT_MS || 15000);
export const PRIVATE_REPLY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

/**
 * Configurable private-reply claim lease duration (seconds).
 * Must exceed serverless route maxDuration + safety margin.
 */
export function getPrivateReplyLeaseSeconds() {
  const configured = Number(process.env.PRIVATE_REPLY_LEASE_SECONDS || 120);
  return Number.isFinite(configured) && configured >= 30 ? Math.floor(configured) : 120;
}

// ─── Structured Meta Error Classification ───
// Note: Graph API code mappings are labeled Inferred until independently verified live on v25.0.
export function classifyMetaError({ httpStatus = null, error = null, transportError = null } = {}) {
  if (transportError) {
    const isAbort = transportError.name === "AbortError" || /timeout|aborted/i.test(transportError.message || "");
    return {
      category: "ambiguous_network",
      retryableForWebhook: true,
      safeToResetPrivateReply: false, // NEVER auto-reset on timeout/network ambiguity
      requiresReconnect: false,
      httpStatus: null,
      code: null,
      subcode: null,
      fbtraceId: null,
      message: isAbort
        ? "Request to Meta timed out; delivery outcome is unconfirmed."
        : `Network error communicating with Meta: ${transportError.message || "connection error"}`,
    };
  }

  const code = error?.code ?? null;
  const subcode = error?.error_subcode ?? null;
  const fbtraceId = error?.fbtrace_id ?? null;
  const rawMessage = error?.message || `Meta Graph API error (HTTP ${httpStatus || "unknown"})`;

  if (code === 190) {
    return {
      category: "token_expired",
      retryableForWebhook: false,
      safeToResetPrivateReply: true,
      requiresReconnect: true,
      httpStatus,
      code,
      subcode,
      fbtraceId,
      message: "Meta access token expired or revoked. Please reconnect this channel in Settings.",
    };
  }

  if (code === 10 || (typeof code === "number" && code >= 200 && code <= 299)) {
    return {
      category: "permission_missing",
      retryableForWebhook: false,
      safeToResetPrivateReply: true,
      requiresReconnect: true,
      httpStatus,
      code,
      subcode,
      fbtraceId,
      message: `Missing required Meta permission (${rawMessage}). Reconnect with comment permissions enabled.`,
    };
  }

  if (code === 4 || code === 17 || code === 32 || code === 613 || httpStatus === 429) {
    return {
      category: "rate_limited",
      retryableForWebhook: true,
      safeToResetPrivateReply: true,
      requiresReconnect: false,
      httpStatus,
      code,
      subcode,
      fbtraceId,
      message: "Meta API rate limit reached. Please wait briefly before retrying.",
    };
  }

  if (code === 100 && subcode === 33) {
    return {
      category: "comment_unavailable",
      retryableForWebhook: false,
      safeToResetPrivateReply: true,
      requiresReconnect: false,
      httpStatus,
      code,
      subcode,
      fbtraceId,
      message: "Comment was deleted, hidden, or is no longer accessible on Meta.",
    };
  }

  if (
    /private repl|window|outside|already replied|not eligible|live.*comment/i.test(rawMessage) ||
    code === 10900 ||
    code === 10903
  ) {
    return {
      category: "private_reply_ineligible",
      retryableForWebhook: false,
      safeToResetPrivateReply: true,
      requiresReconnect: false,
      httpStatus,
      code,
      subcode,
      fbtraceId,
      message: `Private reply not permitted by Meta: ${rawMessage}`,
    };
  }

  if (httpStatus && httpStatus >= 500 || code === 1 || code === 2) {
    return {
      category: "meta_temporary_outage",
      retryableForWebhook: true,
      safeToResetPrivateReply: false, // Ambiguous 5xx MUST go to reconciliation_required
      requiresReconnect: false,
      httpStatus,
      code,
      subcode,
      fbtraceId,
      message: "Meta experienced a temporary server error; delivery outcome is unconfirmed.",
    };
  }

  if (httpStatus === 400 || code === 100) {
    return {
      category: "invalid_request",
      retryableForWebhook: false,
      safeToResetPrivateReply: true,
      requiresReconnect: false,
      httpStatus,
      code,
      subcode,
      fbtraceId,
      message: rawMessage,
    };
  }

  return {
    category: "unknown_error",
    retryableForWebhook: false,
    safeToResetPrivateReply: false, // Unknown errors fail safely to reconciliation_required
    requiresReconnect: false,
    httpStatus,
    code,
    subcode,
    fbtraceId,
    message: rawMessage,
  };
}

/**
 * Low-level Meta Graph API fetch with explicit AbortController timeout.
 * Never logs access tokens.
 */
async function metaGraphRequest(path, { method = "GET", accessToken, body = null, timeoutMs = META_COMMENT_HTTP_TIMEOUT_MS } = {}) {
  if (!accessToken) {
    return {
      ok: false,
      classified: classifyMetaError({
        httpStatus: 401,
        error: { code: 190, message: "No access token configured for this channel" },
      }),
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const url = path.startsWith("http") ? path : `${META_COMMENTS_GRAPH_BASE}${path}`;
    const headers = {
      Authorization: `Bearer ${accessToken}`,
    };
    const fetchOpts = {
      method,
      headers,
      signal: controller.signal,
    };

    if (body !== null && method !== "GET" && method !== "DELETE") {
      headers["Content-Type"] = "application/json";
      fetchOpts.body = JSON.stringify(body);
    }

    const res = await fetch(url, fetchOpts);
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }

    if (!res.ok || data?.error) {
      return {
        ok: false,
        status: res.status,
        data,
        classified: classifyMetaError({
          httpStatus: res.status,
          error: data?.error || { message: `HTTP ${res.status}` },
        }),
      };
    }

    return {
      ok: true,
      status: res.status,
      data,
      classified: null,
    };
  } catch (err) {
    return {
      ok: false,
      status: null,
      data: null,
      classified: classifyMetaError({ transportError: err }),
    };
  } finally {
    clearTimeout(timer);
  }
}

// ─── Deterministic Fingerprinting & Verb Normalization ───

export function computeEventFingerprint(parts = []) {
  const normalized = parts.map((p) => String(p ?? "").trim()).join("|");
  return crypto.createHash("sha256").update(normalized, "utf8").digest("hex").slice(0, 16);
}

/**
 * Normalize Facebook `feed` comment verbs strictly.
 * Unknown verbs return `null` and must NEVER be treated as new comments.
 */
export function normalizeFacebookCommentVerb(verb) {
  const v = String(verb || "").trim().toLowerCase();
  if (v === "add") return "add";
  if (v === "edit" || v === "edited") return "update";
  if (v === "delete" || v === "remove") return "delete";
  if (v === "hide") return "hide";
  if (v === "unhide") return "unhide";
  return null;
}

/**
 * Parse Instagram `comments` webhook events (`object === "instagram"`, `entry[].changes[]`).
 * Ignores `live_comments` in initial scope unless explicitly included, and ignores non-comment changes.
 */
export function parseInstagramCommentWebhook(body) {
  if (!body || body.object !== "instagram") return [];
  const entries = Array.isArray(body.entry) ? body.entry : [];
  const results = [];

  for (const entry of entries) {
    const igAccountId = entry?.id ? String(entry.id) : null;
    const entryTime = typeof entry?.time === "number" ? Math.floor(entry.time) : Math.floor(Date.now() / 1000);
    const changes = Array.isArray(entry?.changes) ? entry.changes : [];

    for (const change of changes) {
      if (change?.field !== "comments") continue;
      const val = change?.value || {};
      const commentId = val.id || val.comment_id ? String(val.id || val.comment_id) : null;
      if (!igAccountId || !commentId) continue;

      const text = typeof val.text === "string" ? val.text : null;
      const fingerprint = computeEventFingerprint(["ig", igAccountId, commentId, "add", text || "", entryTime]);

      results.push({
        channel: "instagram",
        source: "comments",
        verb: "add",
        rawVerb: "add",
        connectedAccountId: igAccountId,
        commentId,
        parentCommentId: val.parent_id ? String(val.parent_id) : null,
        mediaId: val.media?.id ? String(val.media.id) : null,
        postId: null,
        authorId: val.from?.id ? String(val.from.id) : null,
        authorUsername: val.from?.username ? String(val.from.username) : null,
        authorName: val.from?.username ? `@${val.from.username}` : null,
        text,
        entryTime,
        eventFingerprint: fingerprint,
        externalEventId: `ig_comment:${igAccountId}:${commentId}:add`,
        commentCreatedAt: new Date(entryTime * 1000).toISOString(),
      });
    }
  }

  return results;
}

/**
 * Parse Facebook Page `feed` comment webhook events (`object === "page"`, `entry[].changes[]`).
 * Strictly filters `field === "feed"` AND `value.item === "comment"`.
 * Unknown verbs are returned with `verb: null` so the route logs & ACKs safely without mutating state.
 */
export function parseFacebookCommentWebhook(body) {
  if (!body || body.object !== "page") return [];
  const entries = Array.isArray(body.entry) ? body.entry : [];
  const results = [];

  for (const entry of entries) {
    const pageId = entry?.id ? String(entry.id) : null;
    const entryTime = typeof entry?.time === "number" ? Math.floor(entry.time) : Math.floor(Date.now() / 1000);
    const changes = Array.isArray(entry?.changes) ? entry.changes : [];

    for (const change of changes) {
      if (change?.field !== "feed") continue;
      const val = change?.value || {};
      if (val.item !== "comment") continue;

      const commentId = val.comment_id ? String(val.comment_id) : null;
      if (!pageId || !commentId) continue;

      const rawVerb = String(val.verb || "").trim().toLowerCase();
      const verb = normalizeFacebookCommentVerb(rawVerb);
      const postId = val.post_id ? String(val.post_id) : null;
      // On Facebook, top-level comments have parent_id === post_id; nested replies have parent_id !== post_id
      const rawParent = val.parent_id ? String(val.parent_id) : null;
      const parentCommentId = rawParent && rawParent !== postId ? rawParent : null;
      const text = typeof val.message === "string" ? val.message : null;

      const fingerprint = computeEventFingerprint([
        "fb",
        pageId,
        commentId,
        verb || rawVerb,
        verb === "update" || verb === "add" ? (text || "") : "",
        entryTime,
      ]);

      let externalEventId;
      if (verb === "add") {
        externalEventId = `fb_comment:${pageId}:${commentId}:add`;
      } else if (verb === "delete") {
        externalEventId = `fb_comment:${pageId}:${commentId}:delete`;
      } else if (verb === "update") {
        externalEventId = `fb_comment:${pageId}:${commentId}:update:${fingerprint}`;
      } else if (verb === "hide" || verb === "unhide") {
        externalEventId = `fb_comment:${pageId}:${commentId}:${verb}:${fingerprint}`;
      } else {
        externalEventId = `fb_comment:${pageId}:${commentId}:unknown:${fingerprint}`;
      }

      const createdIso =
        typeof val.created_time === "number" && val.created_time > 0
          ? new Date(val.created_time * 1000).toISOString()
          : new Date(entryTime * 1000).toISOString();

      results.push({
        channel: "facebook",
        source: "feed",
        verb,
        rawVerb,
        connectedAccountId: pageId,
        commentId,
        parentCommentId,
        mediaId: null,
        postId,
        authorId: val.from?.id ? String(val.from.id) : null,
        authorUsername: null,
        authorName: val.from?.name ? String(val.from.name) : null,
        text,
        entryTime,
        eventFingerprint: fingerprint,
        externalEventId,
        commentCreatedAt: createdIso,
      });
    }
  }

  return results;
}

// ─── Instagram Graph API Comment Operations ───

export async function getInstagramComment({ commentId, accessToken }) {
  const fields = "id,text,timestamp,username,from{id,username},hidden,parent_id,media{id,caption,permalink},replies{id,text,timestamp,username,hidden}";
  return metaGraphRequest(`/${encodeURIComponent(commentId)}?fields=${encodeURIComponent(fields)}`, {
    method: "GET",
    accessToken,
  });
}

export async function replyToInstagramComment({ commentId, message, accessToken }) {
  return metaGraphRequest(`/${encodeURIComponent(commentId)}/replies`, {
    method: "POST",
    accessToken,
    body: { message },
  });
}

export async function setInstagramCommentHidden({ commentId, hide, accessToken }) {
  return metaGraphRequest(`/${encodeURIComponent(commentId)}`, {
    method: "POST",
    accessToken,
    body: { hide: Boolean(hide) },
  });
}

export async function deleteInstagramComment({ commentId, accessToken }) {
  return metaGraphRequest(`/${encodeURIComponent(commentId)}`, {
    method: "DELETE",
    accessToken,
  });
}

/**
 * Instagram Private Reply — gated behind ENABLE_INSTAGRAM_PRIVATE_REPLIES=true
 * until Blocking Question Q1 (Option A SUAT vs Option B Page Token) is verified live.
 */
export async function sendInstagramPrivateReply({ igAccountId, commentId, message, accessToken }) {
  if (process.env.ENABLE_INSTAGRAM_PRIVATE_REPLIES !== "true") {
    return {
      ok: false,
      classified: {
        category: "private_reply_ineligible",
        retryableForWebhook: false,
        safeToResetPrivateReply: true,
        requiresReconnect: false,
        httpStatus: 501,
        code: null,
        subcode: null,
        fbtraceId: null,
        message: "Instagram Private Replies are disabled pending live verification of endpoint/token mode (ENABLE_INSTAGRAM_PRIVATE_REPLIES).",
      },
    };
  }
  return metaGraphRequest(`/${encodeURIComponent(igAccountId)}/messages`, {
    method: "POST",
    accessToken,
    body: {
      recipient: { comment_id: String(commentId) },
      message: { text: String(message) },
    },
  });
}

// ─── Facebook Page Graph API Comment Operations ───

export async function getFacebookComment({ commentId, accessToken }) {
  const fields = "id,message,created_time,from,is_hidden,can_reply_privately,parent,comments{id,message,created_time,from,is_hidden}";
  return metaGraphRequest(`/${encodeURIComponent(commentId)}?fields=${encodeURIComponent(fields)}`, {
    method: "GET",
    accessToken,
  });
}

export async function replyToFacebookComment({ commentId, message, accessToken }) {
  return metaGraphRequest(`/${encodeURIComponent(commentId)}/comments`, {
    method: "POST",
    accessToken,
    body: { message },
  });
}

export async function setFacebookCommentHidden({ commentId, isHidden, accessToken }) {
  return metaGraphRequest(`/${encodeURIComponent(commentId)}`, {
    method: "POST",
    accessToken,
    body: { is_hidden: Boolean(isHidden) },
  });
}

export async function deleteFacebookComment({ commentId, accessToken }) {
  return metaGraphRequest(`/${encodeURIComponent(commentId)}`, {
    method: "DELETE",
    accessToken,
  });
}

export async function sendFacebookPrivateReply({ pageId, commentId, message, accessToken }) {
  return metaGraphRequest(`/${encodeURIComponent(pageId)}/messages`, {
    method: "POST",
    accessToken,
    body: {
      recipient: { comment_id: String(commentId) },
      message: { text: String(message) },
    },
  });
}

// ─── Page-Only Diagnostics (Never calls GET /{igAccountId}/subscribed_apps) ───

/**
 * Inspect connected Facebook Page subscription & whether it links to a given Instagram Account ID.
 * Returns accurate 8-state diagnostic fields without overstating Instagram webhook readiness.
 */
export async function inspectLinkedPageDiagnostics({
  instagramAccountId = null,
  hasInstagramToken = false,
  facebookPageId = null,
  facebookAccessToken = null,
  hasReceivedIgComment = false,
} = {}) {
  const result = {
    instagramConnected: Boolean(instagramAccountId && hasInstagramToken),
    linkedPageIdentified: false,
    linkedPageVerifiedForIg: false,
    pageAccessTokenAvailable: Boolean(facebookAccessToken),
    pageSubscribed: false,
    pageSubscribedFields: [],
    pageFeedSubscribed: false,
    igCommentsDashboardNote: "Verify `comments` is subscribed on the Instagram object in Meta App Dashboard.",
    endToEndIgDeliveryVerified: Boolean(hasReceivedIgComment),
    statusLabel: "Page link not detected",
    warning: null,
    error: null,
  };

  if (!facebookPageId) {
    result.statusLabel = "Page link not detected";
    result.warning = "No connected Facebook Page found. Connect your Facebook Page to verify Page webhook subscriptions.";
    return result;
  }

  result.linkedPageIdentified = true;

  if (!facebookAccessToken) {
    result.statusLabel = "Cannot verify Page subscription, reconnect Facebook Page";
    result.warning = "A Facebook Page ID is saved, but no Page Access Token is stored.";
    return result;
  }

  // 1. Check whether this Page is actually linked to the connected Instagram account
  if (instagramAccountId) {
    const linkRes = await metaGraphRequest(
      `/${encodeURIComponent(facebookPageId)}?fields=id,name,instagram_business_account{id}`,
      { method: "GET", accessToken: facebookAccessToken }
    );
    if (linkRes.ok && linkRes.data?.instagram_business_account?.id) {
      result.linkedPageVerifiedForIg =
        String(linkRes.data.instagram_business_account.id) === String(instagramAccountId);
    }
  }

  // 2. Check Page webhook subscriptions via GET /{pageId}/subscribed_apps
  const subRes = await metaGraphRequest(`/${encodeURIComponent(facebookPageId)}/subscribed_apps`, {
    method: "GET",
    accessToken: facebookAccessToken,
  });

  if (!subRes.ok) {
    result.statusLabel = "Page subscription verification failed";
    result.error = subRes.classified?.message || "Failed to query Page subscribed_apps";
    return result;
  }

  const apps = Array.isArray(subRes.data?.data) ? subRes.data.data : [];
  const allFields = [...new Set(apps.flatMap((a) => (Array.isArray(a.subscribed_fields) ? a.subscribed_fields : [])))];
  result.pageSubscribed = apps.length > 0;
  result.pageSubscribedFields = allFields;
  result.pageFeedSubscribed = allFields.includes("feed");

  if (!result.pageFeedSubscribed) {
    result.statusLabel = "Page feed subscription is missing";
    result.warning = "Your connected Facebook Page is not subscribed to `feed`. Reconnect with Facebook Comments enabled.";
  } else if (instagramAccountId && !result.linkedPageVerifiedForIg) {
    result.statusLabel = "Your connected Facebook Page is subscribed. Instagram link not yet verified.";
    result.warning = "Connected Messenger Page is subscribed to `feed`, but link to this Instagram account could not be confirmed.";
  } else {
    result.statusLabel = result.endToEndIgDeliveryVerified
      ? "Page subscription verified"
      : "Your connected Facebook Page is subscribed. Instagram comment delivery has not yet been verified.";
  }

  return result;
}

// ─── Platform-Specific Private-Reply Eligibility Evaluators ───

export function checkInstagramPrivateReplyEligibility(comment, { hasAccessToken = true } = {}) {
  if (!comment) return { eligible: false, reason: "comment_not_found", label: "Comment not found" };
  if (comment.is_deleted) return { eligible: false, reason: "comment_deleted", label: "Comment deleted" };
  if (comment.is_from_business) return { eligible: false, reason: "business_authored", label: "Own business comment" };
  if (comment.private_reply_state === "sent") return { eligible: false, reason: "already_sent", label: "Private reply already sent" };
  if (comment.private_reply_state === "sending") return { eligible: false, reason: "in_progress", label: "Private reply currently sending" };
  if (comment.private_reply_state === "reconciliation_required") {
    return { eligible: false, reason: "reconciliation_required", label: "Blocked — reconciliation required" };
  }
  if (!hasAccessToken) return { eligible: false, reason: "missing_token", label: "Reconnect Instagram" };
  if (process.env.ENABLE_INSTAGRAM_PRIVATE_REPLIES !== "true") {
    return {
      eligible: false,
      reason: "ig_private_replies_gated_q1",
      label: "Disabled pending live Q1 verification",
    };
  }

  // Conservative Live comment handling — never assert live broadcast state locally
  if (comment.metadata?.source === "live_comments") {
    return {
      eligible: false,
      manualAllowed: true,
      reason: "live_comment_eligibility_unknown",
      label: "Eligibility unknown (Live comment — manual attempt only)",
    };
  }

  const createdMs = comment.comment_created_at ? new Date(comment.comment_created_at).getTime() : null;
  if (createdMs && Date.now() - createdMs > PRIVATE_REPLY_WINDOW_MS) {
    return { eligible: false, reason: "window_expired", label: "7-day private reply window expired" };
  }

  return { eligible: true, reason: "eligible", label: "Eligible (1x private reply within 7 days)" };
}

export function checkFacebookPrivateReplyEligibility(comment, { hasAccessToken = true, apiCanReplyPrivately = null } = {}) {
  if (!comment) return { eligible: false, reason: "comment_not_found", label: "Comment not found" };
  if (comment.is_deleted) return { eligible: false, reason: "comment_deleted", label: "Comment deleted" };
  if (comment.is_from_business) return { eligible: false, reason: "business_authored", label: "Own Page comment" };
  if (comment.private_reply_state === "sent") return { eligible: false, reason: "already_sent", label: "Private reply already sent" };
  if (comment.private_reply_state === "sending") return { eligible: false, reason: "in_progress", label: "Private reply currently sending" };
  if (comment.private_reply_state === "reconciliation_required") {
    return { eligible: false, reason: "reconciliation_required", label: "Blocked — reconciliation required" };
  }
  if (!hasAccessToken) return { eligible: false, reason: "missing_token", label: "Reconnect Facebook Page" };

  // Respect Meta's authoritative `can_reply_privately` field when fetched
  if (apiCanReplyPrivately === false) {
    return { eligible: false, reason: "meta_can_reply_privately_false", label: "Not eligible per Meta (can_reply_privately=false)" };
  }

  const createdMs = comment.comment_created_at ? new Date(comment.comment_created_at).getTime() : null;
  if (createdMs && Date.now() - createdMs > PRIVATE_REPLY_WINDOW_MS) {
    return { eligible: false, reason: "window_expired", label: "7-day private reply window expired" };
  }

  return { eligible: true, reason: "eligible", label: "Eligible (1x private reply within 7 days)" };
}

// ─── Best-Effort Post / Media Caption Fetchers (for Comment -> Product Resolution) ───

export async function getInstagramMediaCaption({ mediaId, accessToken, timeoutMs = 4000 }) {
  if (!mediaId || !accessToken) return { ok: false, caption: null, permalink: null };
  const res = await metaGraphRequest(
    `/${encodeURIComponent(mediaId)}?fields=caption,permalink`,
    { method: "GET", accessToken, timeoutMs }
  );
  if (!res.ok) return { ok: false, caption: null, permalink: null };
  return {
    ok: true,
    caption: typeof res.data?.caption === "string" ? res.data.caption.slice(0, 1000) : null,
    permalink: typeof res.data?.permalink === "string" ? res.data.permalink : null,
  };
}

export async function getFacebookPostCaption({ postId, accessToken, timeoutMs = 4000 }) {
  if (!postId || !accessToken) return { ok: false, caption: null, permalink: null };
  const res = await metaGraphRequest(
    `/${encodeURIComponent(postId)}?fields=message,permalink_url`,
    { method: "GET", accessToken, timeoutMs }
  );
  if (!res.ok) return { ok: false, caption: null, permalink: null };
  return {
    ok: true,
    caption: typeof res.data?.message === "string" ? res.data.message.slice(0, 1000) : null,
    permalink: typeof res.data?.permalink_url === "string" ? res.data.permalink_url : null,
  };
}
