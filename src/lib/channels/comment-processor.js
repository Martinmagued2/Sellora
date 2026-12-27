/**
 * Unified Social Comment Processor (Instagram & Facebook Page)
 *
 * Implements all v3.3 engineering & security invariants:
 *  - Own-reply webhook race handling (verified business author ID primary,
 *    `social_comment_replies.external_reply_id` secondary — never text matching).
 *  - Remove-before-add tombstones (`is_deleted = true`, `is_tombstone = true`,
 *    all PII/content nulled, `metadata = '{}'`, resurrection impossible).
 *  - Independent per-attribute event ordering (`text_event_time` vs `hidden_event_time`)
 *    with equal-timestamp canonical Meta fetch & bounded reconciliation queue.
 *  - Atomic private-reply claim/lease/fencing state machine (`not_sent` -> `sending`
 *    -> `sent` | `not_sent` | `reconciliation_required`).
 *  - Lazy expired-lease sweep (expired `sending` -> `reconciliation_required`, NEVER `not_sent`).
 *  - Merchant automation rule evaluation (disabled by default, mandatory human escalation).
 */

import crypto from "crypto";
import { createClient } from "@supabase/supabase-js";
import {
  getFacebookComment,
  getInstagramComment,
  getInstagramMediaCaption,
  getFacebookPostCaption,
  replyToFacebookComment,
  replyToInstagramComment,
  sendFacebookPrivateReply,
  sendInstagramPrivateReply,
  checkFacebookPrivateReplyEligibility,
  checkInstagramPrivateReplyEligibility,
  getPrivateReplyLeaseSeconds,
} from "./meta-comments";
import { classifyAndDraftCommentReply, MANDATORY_ESCALATION_CATEGORIES } from "@/lib/ai/comments";
import { persistConversationState } from "@/lib/ai/conversation-state";
import { detectCustomerLanguage } from "@/lib/ai/security";
import { notify } from "@/lib/notifications";

let _supabase = null;
function getSupabase(dbClient = null) {
  if (dbClient) return dbClient;
  if (!_supabase) {
    _supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.SUPABASE_SERVICE_ROLE_KEY
    );
  }
  return _supabase;
}

const DEFAULT_RETENTION_DAYS = 180;
const DELETED_TOMBSTONE_RETENTION_DAYS = 90;

function addDaysIso(days) {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

/**
 * Determine if an inbound comment event was authored by the connected business itself.
 * Uses verified platform account identifiers ONLY — never text matching.
 */
export function isBusinessAuthoredEvent(event, account = {}) {
  if (!event) return false;
  if (event.authorId && event.connectedAccountId && String(event.authorId) === String(event.connectedAccountId)) {
    return true;
  }
  if (event.channel === "instagram" && event.authorUsername && account?.instagram_handle) {
    const cleanHandle = String(account.instagram_handle).replace(/^@/, "").trim().toLowerCase();
    const cleanAuthor = String(event.authorUsername).replace(/^@/, "").trim().toLowerCase();
    if (cleanHandle && cleanAuthor && cleanHandle === cleanAuthor) {
      return true;
    }
  }
  if (event.channel === "facebook" && event.authorId && account?.facebook_page_id) {
    if (String(event.authorId) === String(account.facebook_page_id)) {
      return true;
    }
  }
  return false;
}

/**
 * Process an inbound Instagram or Facebook comment webhook event idempotently.
 */
export async function processIncomingComment({
  accountId,
  account = {},
  event,
  accessToken = null,
  dbClient = null,
}) {
  const db = getSupabase(dbClient);
  const { channel, verb, commentId, connectedAccountId } = event || {};

  if (!accountId || !channel || !commentId || !connectedAccountId) {
    return { status: "ignored", reason: "missing_required_fields" };
  }

  // Unknown Facebook verbs MUST be logged & ACKed safely without mutating state
  if (!verb) {
    console.warn(`[COMMENT-PROCESSOR] Ignoring unknown ${channel} comment verb:`, event.rawVerb);
    return { status: "ignored", reason: "unknown_verb" };
  }

  // 1. Check if this comment already exists in `social_comments`
  const { data: existing } = await db
    .from("social_comments")
    .select("*")
    .eq("account_id", accountId)
    .eq("channel", channel)
    .eq("external_comment_id", commentId)
    .maybeSingle();

  // 2. TERMINAL DELETION / REMOVE-BEFORE-ADD TOMBSTONE
  if (verb === "delete") {
    const nowIso = new Date().toISOString();
    if (!existing) {
      // Remove-before-add: insert minimal tombstone with zero PII
      await db
        .from("social_comments")
        .upsert(
          {
            account_id: accountId,
            channel,
            connected_account_id: connectedAccountId,
            external_comment_id: commentId,
            external_media_id: event.mediaId || null,
            external_post_id: event.postId || null,
            external_parent_comment_id: event.parentCommentId || null,
            is_deleted: true,
            is_tombstone: true,
            deleted_at: nowIso,
            text: null,
            external_author_id: null,
            author_username: null,
            author_name: null,
            ai_suggested_reply: null,
            ai_suggested_private_reply: null,
            metadata: {},
            retention_expires_at: addDaysIso(DELETED_TOMBSTONE_RETENTION_DAYS),
          },
          { onConflict: "account_id,channel,external_comment_id", ignoreDuplicates: true }
        );
      return { status: "tombstoned", commentId };
    }

    // Existing row: actively clear PII/content/drafts/metadata and mark terminal deleted
    await db
      .from("social_comments")
      .update({
        is_deleted: true,
        deleted_at: existing.deleted_at || nowIso,
        text: null,
        external_author_id: null,
        author_username: null,
        author_name: null,
        ai_suggested_reply: null,
        ai_suggested_private_reply: null,
        reconcile_status: "none",
        next_reconcile_at: null,
        reconcile_locked_until: null,
        text_conflict_unresolved: false,
        hidden_conflict_unresolved: false,
        metadata: {},
        retention_expires_at: addDaysIso(DELETED_TOMBSTONE_RETENTION_DAYS),
        updated_at: nowIso,
      })
      .eq("id", existing.id)
      .eq("account_id", accountId);

    return { status: "deleted", commentId };
  }

  // If comment is already deleted/tombstoned, NEVER resurrect it on any late add/edit/hide/unhide
  if (existing?.is_deleted) {
    return { status: "ignored_terminal_deleted", commentId };
  }

  // 3. OWN-REPLY WEBHOOK RACE HANDLING (Primary: business author ID; Secondary: replies table)
  if (verb === "add") {
    const { data: existingReply } = await db
      .from("social_comment_replies")
      .select("id")
      .eq("account_id", accountId)
      .eq("channel", channel)
      .eq("external_reply_id", commentId)
      .maybeSingle();

    if (existingReply) {
      return { status: "ignored_known_own_reply", commentId };
    }

    if (isBusinessAuthoredEvent(event, account)) {
      // Event-before-API-response race: record under `social_comment_replies` if parent exists,
      // and NEVER ingest as a customer comment or trigger automation.
      if (event.parentCommentId) {
        const { data: parentRow } = await db
          .from("social_comments")
          .select("id")
          .eq("account_id", accountId)
          .eq("channel", channel)
          .eq("external_comment_id", event.parentCommentId)
          .maybeSingle();

        if (parentRow) {
          await db
            .from("social_comment_replies")
            .upsert(
              {
                account_id: accountId,
                comment_id: parentRow.id,
                channel,
                external_reply_id: commentId,
                external_parent_comment_id: event.parentCommentId,
                reply_source: "platform_sync",
                text: event.text || null,
                delivery_status: "sent",
                sent_at: event.commentCreatedAt || new Date().toISOString(),
              },
              { onConflict: "account_id,channel,external_reply_id", ignoreDuplicates: true }
            );
        }
      }
      return { status: "recorded_business_reply", commentId };
    }
  }

  // 4. PER-ATTRIBUTE EVENT ORDERING FOR `update` (text)
  if (verb === "update") {
    if (!existing) {
      return { status: "ignored_missing_comment", commentId };
    }
    const prevTime = Number(existing.text_event_time || 0);
    if (event.entryTime < prevTime) {
      return { status: "ignored_stale_text_event", commentId };
    }
    if (event.entryTime === prevTime) {
      if (existing.text_event_fingerprint === event.eventFingerprint) {
        return { status: "ignored_duplicate_text_event", commentId };
      }
      // Equal-timestamp conflict — fetch canonical Meta state; never use hash order
      let canonicalApplied = false;
      if (accessToken) {
        const canonical =
          channel === "facebook"
            ? await getFacebookComment({ commentId, accessToken })
            : await getInstagramComment({ commentId, accessToken });
        const canonicalText = canonical.ok ? (canonical.data?.message ?? canonical.data?.text ?? null) : null;
        if (canonical.ok && canonicalText !== null) {
          await db
            .from("social_comments")
            .update({
              text: canonicalText,
              text_event_time: event.entryTime,
              text_event_fingerprint: event.eventFingerprint,
              text_conflict_unresolved: false,
              reconcile_status: existing.hidden_conflict_unresolved ? "pending" : "resolved",
              updated_at: new Date().toISOString(),
            })
            .eq("id", existing.id)
            .eq("account_id", accountId)
            .eq("is_deleted", false);
          canonicalApplied = true;
        }
      }
      if (!canonicalApplied) {
        await db
          .from("social_comments")
          .update({
            text_conflict_unresolved: true,
            reconcile_status: "pending",
            next_reconcile_at: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq("id", existing.id)
          .eq("account_id", accountId)
          .eq("is_deleted", false);
      }
      return { status: canonicalApplied ? "conflict_resolved_canonical" : "conflict_scheduled", commentId };
    }

    // Newer text event wins independently of hidden_event_time
    await db
      .from("social_comments")
      .update({
        text: event.text,
        text_event_time: event.entryTime,
        text_event_fingerprint: event.eventFingerprint,
        text_conflict_unresolved: false,
        updated_at: new Date().toISOString(),
      })
      .eq("id", existing.id)
      .eq("account_id", accountId)
      .eq("is_deleted", false);

    return { status: "updated_text", commentId };
  }

  // 5. PER-ATTRIBUTE EVENT ORDERING FOR `hide` / `unhide`
  if (verb === "hide" || verb === "unhide") {
    if (!existing) {
      return { status: "ignored_missing_comment", commentId };
    }
    const desiredHidden = verb === "hide";
    const prevTime = Number(existing.hidden_event_time || 0);
    if (event.entryTime < prevTime) {
      return { status: "ignored_stale_hidden_event", commentId };
    }
    if (event.entryTime === prevTime) {
      if (existing.hidden_event_fingerprint === event.eventFingerprint) {
        return { status: "ignored_duplicate_hidden_event", commentId };
      }
      // Equal-timestamp conflict — fetch canonical Meta state
      let canonicalApplied = false;
      if (accessToken) {
        const canonical =
          channel === "facebook"
            ? await getFacebookComment({ commentId, accessToken })
            : await getInstagramComment({ commentId, accessToken });
        const canonicalHidden = canonical.ok
          ? (typeof canonical.data?.is_hidden === "boolean"
              ? canonical.data.is_hidden
              : typeof canonical.data?.hidden === "boolean"
              ? canonical.data.hidden
              : null)
          : null;
        if (canonical.ok && canonicalHidden !== null) {
          await db
            .from("social_comments")
            .update({
              is_hidden: canonicalHidden,
              hidden_event_time: event.entryTime,
              hidden_event_fingerprint: event.eventFingerprint,
              hidden_conflict_unresolved: false,
              reconcile_status: existing.text_conflict_unresolved ? "pending" : "resolved",
              updated_at: new Date().toISOString(),
            })
            .eq("id", existing.id)
            .eq("account_id", accountId)
            .eq("is_deleted", false);
          canonicalApplied = true;
        }
      }
      if (!canonicalApplied) {
        await db
          .from("social_comments")
          .update({
            hidden_conflict_unresolved: true,
            reconcile_status: "pending",
            next_reconcile_at: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq("id", existing.id)
          .eq("account_id", accountId)
          .eq("is_deleted", false);
      }
      return { status: canonicalApplied ? "conflict_resolved_canonical" : "conflict_scheduled", commentId };
    }

    // Newer hide/unhide event wins independently of text_event_time
    await db
      .from("social_comments")
      .update({
        is_hidden: desiredHidden,
        hidden_event_time: event.entryTime,
        hidden_event_fingerprint: event.eventFingerprint,
        hidden_conflict_unresolved: false,
        updated_at: new Date().toISOString(),
      })
      .eq("id", existing.id)
      .eq("account_id", accountId)
      .eq("is_deleted", false);

    return { status: desiredHidden ? "hidden" : "unhidden", commentId };
  }

  // 6. NEW CUSTOMER COMMENT (`verb === "add"`)
  if (existing) {
    return { status: "duplicate_add_ignored", commentId };
  }

  // Best-effort post/media caption lookup so comment-to-product resolution matches real posts
  let postCaption = event.postCaption ? String(event.postCaption).slice(0, 1000) : null;
  let postPermalink = event.postPermalink || null;
  if (!postCaption && accessToken) {
    try {
      if (channel === "instagram" && event.mediaId) {
        const mediaInfo = await getInstagramMediaCaption({ mediaId: event.mediaId, accessToken });
        if (mediaInfo.ok) {
          postCaption = mediaInfo.caption;
          postPermalink = mediaInfo.permalink || postPermalink;
        }
      } else if (channel === "facebook" && event.postId) {
        const postInfo = await getFacebookPostCaption({ postId: event.postId, accessToken });
        if (postInfo.ok) {
          postCaption = postInfo.caption;
          postPermalink = postInfo.permalink || postPermalink;
        }
      }
    } catch {
      // Best-effort only — never block comment ingestion
    }
  }

  // Insert new comment row (non-resurrecting: ignoreDuplicates protects concurrent tombstone)
  const insertPayload = {
    account_id: accountId,
    channel,
    connected_account_id: connectedAccountId,
    external_comment_id: commentId,
    external_media_id: event.mediaId || null,
    external_post_id: event.postId || null,
    external_parent_comment_id: event.parentCommentId || null,
    external_author_id: event.authorId || null,
    author_username: event.authorUsername || null,
    author_name: event.authorName || null,
    text: event.text || null,
    is_from_business: false,
    is_hidden: false,
    is_deleted: false,
    is_tombstone: false,
    text_event_time: event.entryTime,
    text_event_fingerprint: event.eventFingerprint,
    reply_status: "unanswered",
    private_reply_state: "not_sent",
    automation_status: "none",
    comment_created_at: event.commentCreatedAt || new Date().toISOString(),
    metadata: {
      source: event.source || "comments",
      ...(postCaption ? { post_caption: postCaption } : {}),
      ...(postPermalink ? { post_permalink: postPermalink } : {}),
    },
    retention_expires_at: addDaysIso(DEFAULT_RETENTION_DAYS),
  };

  const { data: inserted, error: insertErr } = await db
    .from("social_comments")
    .upsert(insertPayload, {
      onConflict: "account_id,channel,external_comment_id",
      ignoreDuplicates: true,
    })
    .select("*")
    .maybeSingle();

  if (insertErr || !inserted || inserted.is_deleted) {
    return { status: inserted?.is_deleted ? "ignored_terminal_deleted" : "insert_skipped", commentId };
  }

  // 7. Classify & draft safe AI reply + evaluate optional automation rules (disabled by default)
  await evaluateCommentAIAndAutomation({
    db,
    accountId,
    comment: inserted,
    accessToken,
  });

  return { status: "ingested", id: inserted.id, commentId };
}

/**
 * Multi-signal product-to-post resolver (Phase 4.1).
 * 1. Explicit automation rule product link (`matchingRule.products`)
 * 2. Explicit `comment.metadata.product_id`
 * 3. Active catalog match against post caption (`comment.metadata.post_caption`) or comment text
 * Returns `null` when product cannot be identified confidently (AI must ask rather than invent price).
 */
export async function resolveProductForComment(db, accountId, comment, matchingRule = null) {
  if (matchingRule?.products?.id) {
    return matchingRule.products;
  }

  try {
    const metaProductId = comment?.metadata?.product_id || null;
    if (metaProductId) {
      const { data: linked } = await db
        .from("products")
        .select("id, name, price, stock, variants, status")
        .eq("id", metaProductId)
        .eq("account_id", accountId)
        .eq("status", "active")
        .maybeSingle();
      if (linked) return linked;
    }

    const searchSurface = `${comment?.metadata?.post_caption || ""} ${comment?.text || ""}`.trim().toLowerCase();
    if (searchSurface.length >= 3) {
      const { data: products } = await db
        .from("products")
        .select("id, name, price, stock, variants, category")
        .eq("account_id", accountId)
        .eq("status", "active")
        .neq("hidden_from_ai", true)
        .limit(50);

      let best = null;
      let bestScore = 0;
      for (const p of products || []) {
        const nameLower = String(p.name || "").trim().toLowerCase();
        if (nameLower.length < 3) continue;
        let score = 0;
        if (searchSurface.includes(nameLower)) {
          score = 100 + nameLower.length;
        } else {
          const tokens = nameLower.split(/\s+/).filter((t) => t.length >= 4);
          const matchedTokens = tokens.filter((t) => searchSurface.includes(t));
          if (tokens.length > 0 && matchedTokens.length === tokens.length) {
            score = 60 + matchedTokens.length * 10;
          }
        }
        if (score > bestScore) {
          bestScore = score;
          best = p;
        }
      }
      if (best && bestScore >= 60) return best;
    }
  } catch (err) {
    console.warn("[COMMENT-PROCESSOR] Product-to-post resolution warning:", err?.message);
  }

  return null;
}

/**
 * Record a confirmed Private Reply DM into the customer's unified conversation thread
 * and persist `dm_sent` + product/price context so follow-up DMs continue seamlessly.
 */
async function recordPrivateReplyInConversation({ db, accountId, comment, message, messageId, productHint }) {
  try {
    const authorId = comment.external_author_id;
    if (!authorId) return null;

    let { data: customer } = await db
      .from("customers")
      .select("id, name")
      .eq("account_id", accountId)
      .eq("platform_id", authorId)
      .maybeSingle();

    if (!customer) {
      const { data: created } = await db
        .from("customers")
        .insert({
          account_id: accountId,
          name: comment.author_name || comment.author_username || "Customer",
          platform_id: authorId,
          platform: comment.channel,
          channel: comment.channel,
          first_seen_at: new Date().toISOString(),
          is_returning: false,
        })
        .select("id, name")
        .single();
      customer = created;
    }
    if (!customer?.id) return null;

    let { data: conv } = await db
      .from("conversations")
      .select("id, tags, metadata")
      .eq("account_id", accountId)
      .eq("customer_id", customer.id)
      .eq("channel", comment.channel)
      .in("status", ["new", "open", "in_progress", "waiting_customer", "needs_attention", "escalated"])
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (!conv) {
      const { data: createdConv } = await db
        .from("conversations")
        .insert({
          account_id: accountId,
          customer_id: customer.id,
          channel: comment.channel,
          status: "in_progress",
          platform_thread_id: authorId,
          last_message_at: new Date().toISOString(),
        })
        .select("id, tags, metadata")
        .single();
      conv = createdConv;
    }
    if (!conv?.id) return null;

    await db.from("messages").insert({
      conversation_id: conv.id,
      account_id: accountId,
      direction: "outgoing",
      content: message,
      type: "text",
      platform_message_id: messageId || null,
      is_ai: true,
      delivery_status: "delivered",
    });

    const quotedPrices = {};
    const discussedProducts = [];
    if (productHint?.name) {
      discussedProducts.push(productHint.name);
      if (productHint.price !== undefined && productHint.price !== null) {
        quotedPrices[productHint.name] = productHint.price;
      }
    }

    await persistConversationState(db, accountId, conv.id, {
      stage: "dm_sent",
      discussed_products: discussedProducts,
      quoted_prices: quotedPrices,
      dm_sent: true,
      collected_fields: {},
      preferred_language: detectCustomerLanguage(comment.text || ""),
      active_order_id: null,
      updated_at: new Date().toISOString(),
    });

    return conv.id;
  } catch (err) {
    console.warn("[COMMENT-PROCESSOR] Failed to link private DM to conversation:", err?.message);
    return null;
  }
}

/**
 * Run AI classification + draft + merchant automation rule evaluation.
 * Automation is strictly disabled by default; mandatory escalations NEVER auto-reply.
 */
async function evaluateCommentAIAndAutomation({ db, accountId, comment, accessToken }) {
  try {
    // Load enabled automation rules for this merchant & channel
    const { data: rules } = await db
      .from("comment_automation_rules")
      .select("*, products(id, name, price, currency, stock)")
      .eq("account_id", accountId)
      .eq("enabled", true)
      .in("channel", ["all", comment.channel]);

    const matchingRule = findMatchingRule(rules || [], comment);
    const productHint = await resolveProductForComment(db, accountId, comment, matchingRule);

    const ai = await classifyAndDraftCommentReply({
      accountId,
      commentText: comment.text || "",
      channel: comment.channel,
      productHint,
    });

    const minClassConf = Number(matchingRule?.min_classification_confidence ?? 0.85);
    const minReplyConf = Number(matchingRule?.min_reply_confidence ?? 0.85);

    const mustEscalate =
      ai.shouldEscalate ||
      ai.conflicting ||
      MANDATORY_ESCALATION_CATEGORIES.has(ai.classification) ||
      ai.classificationConfidence < minClassConf;

    let automationStatus = "none";
    if (mustEscalate) {
      automationStatus = "escalated";
    } else if (matchingRule) {
      automationStatus = matchingRule.mode === "auto" ? "auto_replied" : "pending_approval";
    }

    // Save AI classification + drafts first
    await db
      .from("social_comments")
      .update({
        ai_classification: ai.classification,
        ai_classification_confidence: ai.classificationConfidence,
        ai_suggested_reply: ai.suggestedPublicReply,
        ai_reply_confidence: ai.replyConfidence,
        ai_suggested_private_reply: ai.suggestedPrivateReply,
        automation_status: mustEscalate ? "escalated" : matchingRule ? "pending_approval" : "none",
        updated_at: new Date().toISOString(),
      })
      .eq("id", comment.id)
      .eq("account_id", accountId)
      .eq("is_deleted", false);

    // Notify merchant on mandatory escalations
    if (mustEscalate && MANDATORY_ESCALATION_CATEGORIES.has(ai.classification)) {
      await notify(accountId, {
        category: "messages",
        type: "comment_escalation",
        title: `Urgent ${comment.channel === "instagram" ? "Instagram" : "Facebook"} comment requires attention`,
        message: `${ai.classification.replace(/_/g, " ")} from ${comment.author_username || comment.author_name || "customer"}`,
        priority: "high",
        actionUrl: "/dashboard/conversations?tab=comments",
        actionLabel: "Review Comment",
        related_id: comment.id,
        related_type: "social_comment",
      }).catch(() => {});
      return;
    }

    // Only auto-send if an enabled rule explicitly uses `mode === 'auto'`,
    // classification is confident & non-escalated, AND reply confidence passes threshold.
    if (
      !mustEscalate &&
      matchingRule &&
      matchingRule.mode === "auto" &&
      accessToken &&
      ai.replyConfidence >= minReplyConf
    ) {
      // Phase 4.2 & 4.3: Attempt Private DM FIRST so we NEVER falsely claim "sent you a DM" if delivery fails!
      let privateDmConfirmed = false;
      if (matchingRule.private_reply_enabled) {
        const privateText = matchingRule.use_ai_reply
          ? ai.suggestedPrivateReply || matchingRule.private_reply_template
          : matchingRule.private_reply_template;

        if (privateText && privateText.trim()) {
          const elig =
            comment.channel === "facebook"
              ? checkFacebookPrivateReplyEligibility(comment, { hasAccessToken: true })
              : checkInstagramPrivateReplyEligibility(comment, { hasAccessToken: true });

          if (elig.eligible) {
            const dmRes = await executePrivateReplyWithLease({
              dbClient: db,
              accountId,
              comment,
              message: privateText.trim(),
              accessToken,
            });
            if (dmRes?.ok) {
              privateDmConfirmed = true;
              await recordPrivateReplyInConversation({
                db,
                accountId,
                comment,
                message: privateText.trim(),
                messageId: dmRes.messageId,
                productHint,
              });
            }
          }
        }
      }

      // Public auto-reply (honest about DM delivery!)
      if (matchingRule.public_reply_enabled) {
        let publicText = matchingRule.use_ai_reply
          ? ai.suggestedPublicReply
          : matchingRule.public_reply_template;

        // Guard: NEVER claim we sent a DM unless Meta API actually confirmed delivery!
        const claimsDmSent = /\b(sent\s+you\s+a\s+dm|messaged\s+you|check\s+your\s+(inbox|dm|dms))\b|(بعتنالك\s+رسالة|شوف\s+الخاص|ba3atnalak\s+dm)/i;
        if (publicText && claimsDmSent.test(publicText) && !privateDmConfirmed) {
          const lang = detectCustomerLanguage(comment.text || "");
          publicText =
            lang === "ar"
              ? "أهلاً بك! تقدر تبعتلنا رسالة خاصة وهنبعتلك كل التفاصيل والسعر فوراً."
              : lang === "franco"
              ? "Ahlan beek! Ab3atlana DM w hanb3atlak el se3r wel details 3ala tool."
              : "Thanks for reaching out! Please send us a quick DM and we'll share the full details right away.";
        }

        if (publicText && publicText.trim()) {
          const targetId =
            comment.channel === "instagram"
              ? comment.external_parent_comment_id || comment.external_comment_id
              : comment.external_comment_id;

          const replyRes =
            comment.channel === "instagram"
              ? await replyToInstagramComment({ commentId: targetId, message: publicText.trim(), accessToken })
              : await replyToFacebookComment({ commentId: targetId, message: publicText.trim(), accessToken });

          if (replyRes.ok && replyRes.data?.id) {
            await db.from("social_comment_replies").upsert(
              {
                account_id: accountId,
                comment_id: comment.id,
                channel: comment.channel,
                external_reply_id: String(replyRes.data.id),
                external_parent_comment_id: targetId,
                reply_source: "sellora_ai_auto",
                text: publicText.trim(),
                delivery_status: "sent",
                sent_at: new Date().toISOString(),
              },
              { onConflict: "account_id,channel,external_reply_id" }
            );
            await db
              .from("social_comments")
              .update({
                reply_status: "replied",
                automation_status: "auto_replied",
                delivery_error: null,
                updated_at: new Date().toISOString(),
              })
              .eq("id", comment.id)
              .eq("account_id", accountId);
          } else {
            await db
              .from("social_comments")
              .update({
                automation_status: "failed",
                delivery_error: replyRes.classified?.message || "Auto-reply failed",
                updated_at: new Date().toISOString(),
              })
              .eq("id", comment.id)
              .eq("account_id", accountId);
          }
        }
      }
    }
  } catch (err) {
    console.warn("[COMMENT-PROCESSOR] AI/automation evaluation error:", err?.message);
  }
}

function findMatchingRule(rules, comment) {
  if (!Array.isArray(rules) || rules.length === 0) return null;
  const textLower = String(comment.text || "").toLowerCase();

  // Prefer media-specific rule first
  for (const rule of rules) {
    if (rule.external_media_id && comment.external_media_id && rule.external_media_id === comment.external_media_id) {
      if (matchesKeywords(rule.keywords, textLower)) return rule;
    }
  }
  // Then general rules
  for (const rule of rules) {
    if (!rule.external_media_id && matchesKeywords(rule.keywords, textLower)) {
      return rule;
    }
  }
  return null;
}

function matchesKeywords(keywords, textLower) {
  if (!Array.isArray(keywords) || keywords.length === 0) return true;
  return keywords.some((kw) => kw && textLower.includes(String(kw).trim().toLowerCase()));
}

// ─── Atomic Private-Reply Claim, Lease, Fencing & Reconciliation ───

/**
 * Lazy & scheduled sweep: move any expired `sending` lease strictly to `reconciliation_required`.
 * NEVER returns an expired lease automatically to `not_sent`.
 */
export async function recoverExpiredPrivateReplyLeases({ accountId = null, limit = 100, dbClient = null } = {}) {
  const db = getSupabase(dbClient);
  const nowIso = new Date().toISOString();

  let query = db
    .from("social_comments")
    .update({
      private_reply_state: "reconciliation_required",
      private_reply_claim_token: null,
      private_reply_lease_expires_at: null,
      private_reply_error: "Claim lease expired before Meta response was confirmed",
      updated_at: nowIso,
    })
    .eq("private_reply_state", "sending")
    .lt("private_reply_lease_expires_at", nowIso);

  if (accountId) {
    query = query.eq("account_id", accountId);
  }

  const { data, error } = await query.select("id, account_id").limit(limit);
  if (error) {
    console.warn("[PRIVATE-REPLY-LEASE] Recovery warning:", error.message);
    return { recovered: 0, error: error.message };
  }
  return { recovered: (data || []).length, ids: (data || []).map((r) => r.id) };
}

/**
 * Execute a Private Reply with atomic claim-before-send, lease, and claim-token fencing.
 */
export async function executePrivateReplyWithLease({
  accountId,
  comment,
  message,
  accessToken,
  dbClient = null,
}) {
  const db = getSupabase(dbClient);

  // Lazy safety check: expire stale lease on this account first
  await recoverExpiredPrivateReplyLeases({ accountId, limit: 20, dbClient: db });

  const claimToken = crypto.randomUUID();
  const leaseSeconds = getPrivateReplyLeaseSeconds();
  const claimedAt = new Date();
  const leaseExpiresAt = new Date(claimedAt.getTime() + leaseSeconds * 1000);

  // 1. Atomic conditional claim (`not_sent` -> `sending`)
  const { data: claimedRows, error: claimErr } = await db
    .from("social_comments")
    .update({
      private_reply_state: "sending",
      private_reply_claimed_at: claimedAt.toISOString(),
      private_reply_lease_expires_at: leaseExpiresAt.toISOString(),
      private_reply_claim_token: claimToken,
      private_reply_error: null,
      updated_at: claimedAt.toISOString(),
    })
    .eq("id", comment.id)
    .eq("account_id", accountId)
    .eq("is_deleted", false)
    .eq("is_from_business", false)
    .eq("private_reply_state", "not_sent")
    .select("id, private_reply_claim_token");

  if (claimErr || !claimedRows || claimedRows.length === 0) {
    return {
      ok: false,
      conflict: true,
      error: "Private reply is already sent, currently sending, deleted, or requires reconciliation.",
    };
  }

  // 2. Call Meta Private Replies API (zero automatic retries)
  const metaRes =
    comment.channel === "facebook"
      ? await sendFacebookPrivateReply({
          pageId: comment.connected_account_id,
          commentId: comment.external_comment_id,
          message,
          accessToken,
        })
      : await sendInstagramPrivateReply({
          igAccountId: comment.connected_account_id,
          commentId: comment.external_comment_id,
          message,
          accessToken,
        });

  const nowIso = new Date().toISOString();

  // 3a. Confirmed Meta success -> `sent` (fenced by claimToken)
  if (metaRes.ok && metaRes.data?.message_id) {
    await db
      .from("social_comments")
      .update({
        private_reply_state: "sent",
        private_reply_message_id: String(metaRes.data.message_id),
        private_reply_sent_at: nowIso,
        private_reply_claim_token: null,
        private_reply_lease_expires_at: null,
        private_reply_error: null,
        updated_at: nowIso,
      })
      .eq("id", comment.id)
      .eq("account_id", accountId)
      .eq("private_reply_state", "sending")
      .eq("private_reply_claim_token", claimToken);

    return {
      ok: true,
      state: "sent",
      messageId: String(metaRes.data.message_id),
      recipientId: metaRes.data.recipient_id || null,
    };
  }

  // 3b. Definitive non-delivery failure -> safe reset to `not_sent` (fenced by claimToken)
  if (metaRes.classified?.safeToResetPrivateReply) {
    await db
      .from("social_comments")
      .update({
        private_reply_state: "not_sent",
        private_reply_claim_token: null,
        private_reply_lease_expires_at: null,
        private_reply_error: metaRes.classified.message,
        updated_at: nowIso,
      })
      .eq("id", comment.id)
      .eq("account_id", accountId)
      .eq("private_reply_state", "sending")
      .eq("private_reply_claim_token", claimToken);

    return {
      ok: false,
      state: "not_sent",
      classified: metaRes.classified,
      error: metaRes.classified.message,
    };
  }

  // 3c. Ambiguous outcome (timeout, network error, 5xx, unknown) -> `reconciliation_required`
  await db
    .from("social_comments")
    .update({
      private_reply_state: "reconciliation_required",
      private_reply_claim_token: null,
      private_reply_lease_expires_at: null,
      private_reply_error: metaRes.classified?.message || "Ambiguous delivery outcome; manual reconciliation required",
      updated_at: nowIso,
    })
    .eq("id", comment.id)
    .eq("account_id", accountId)
    .eq("private_reply_state", "sending")
    .eq("private_reply_claim_token", claimToken);

  return {
    ok: false,
    state: "reconciliation_required",
    classified: metaRes.classified,
    error: metaRes.classified?.message || "Delivery outcome could not be confirmed. Manual reconciliation required.",
  };
}
