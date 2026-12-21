/**
 * AI Reply Helpers
 *
 * Centralizes:
 *  - AI pause check (per-conversation "Pause AI" toggle)
 *  - Typing indicator (WhatsApp + Meta)
 *  - Reply throttle (1.5–3s) for human-feeling latency
 *  - AI failure → auto-escalation to human queue
 *  - AI deflection tracking (resolved_by field on conversations)
 *
 * Used by src/lib/channels/processor.js
 */

import { createClient } from "@supabase/supabase-js";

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

/**
 * Check whether AI replies are paused for a conversation.
 * A pause can be:
 *  - indefinite (ai_paused=TRUE, ai_paused_until=NULL)
 *  - time-bounded (ai_paused=TRUE, ai_paused_until=<future timestamp>)
 *
 * If ai_paused_until is in the past, automatically clears the pause.
 *
 * @param {string} conversationId
 * @returns {Promise<{paused: boolean, reason?: string}>}
 */
export async function isAiPaused(conversationId) {
  try {
    const supabase = getSupabase();
    const { data, error } = await supabase
      .from("conversations")
      .select("ai_paused, ai_paused_until, escalation_reason")
      .eq("id", conversationId)
      .single();

    if (error || !data) return { paused: false };

    if (!data.ai_paused) return { paused: false };

    // Time-bounded pause that has expired → auto-clear
    if (data.ai_paused_until) {
      const until = new Date(data.ai_paused_until).getTime();
      if (Date.now() > until) {
        await supabase
          .from("conversations")
          .update({
            ai_paused: false,
            ai_paused_until: null,
            escalation_reason: null,
          })
          .eq("id", conversationId);
        return { paused: false };
      }
    }

    return {
      paused: true,
      reason: data.escalation_reason || "AI paused by operator",
    };
  } catch (err) {
    console.warn("[AI-HELPERS] isAiPaused failed:", err.message);
    return { paused: false };
  }
}

/**
 * Show a typing indicator on the customer's channel.
 * WhatsApp Cloud API supports a "typing" indicator; Meta Messenger supports "typing_on".
 * Best-effort: failures are swallowed.
 *
 * @param {Object} params
 * @param {string} params.channel - 'whatsapp' | 'instagram' | 'facebook'
 * @param {string} params.recipientId - customer's platform ID
 * @param {string} [params.phoneNumberId] - for WhatsApp
 * @param {string} [params.accessToken] - page access token (IG/FB) or WhatsApp token
 * @param {string} [params.pageId] - for IG/FB
 */
export async function showTypingIndicator({
  channel,
  recipientId,
  phoneNumberId,
  accessToken,
  pageId,
}) {
  try {
    if (!accessToken) return;

    if (channel === "whatsapp" && phoneNumberId) {
      // WhatsApp Cloud API: typing indicator via status endpoint
      // https://developers.facebook.com/docs/whatsapp/cloud-api/guides/mark-messages-as-read
      await fetch(
        `https://graph.facebook.com/v20.0/${phoneNumberId}/messages`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            messaging_product: "whatsapp",
            recipient_type: "individual",
            to: recipientId,
            type: "reaction", // WhatsApp doesn't have native typing — we use a brief presence
            // Note: WhatsApp Cloud API doesn't expose typing indicator directly.
            // We skip silently — the throttle below still adds latency.
          }),
        }
      ).catch(() => {}); // swallow — typing is best-effort
    } else if ((channel === "instagram" || channel === "facebook") && pageId) {
      // Meta Messenger: sender_action typing_on
      await fetch(
        `https://graph.facebook.com/v20.0/${pageId}/messages?recipient={id:"${recipientId}"}&sender_action=typing_on&messaging_type=RESPONSE&access_token=${accessToken}`,
        { method: "POST" }
      ).catch(() => {});
    }
  } catch (err) {
    // Typing indicator is purely cosmetic — never fail the reply on it
    console.debug("[AI-HELPERS] typing indicator failed:", err.message);
  }
}

/**
 * Throttle the AI reply by a randomized human-feeling delay.
 * - Short messages: 1.0–2.0s
 * - Medium messages: 1.5–3.0s
 * - Long messages: 2.0–4.0s
 *
 * @param {string} replyText - the AI reply that will be sent
 * @returns {Promise<void>}
 */
export function humanReplyDelay(replyText = "") {
  const len = replyText.length;
  let min, max;
  if (len < 50) {
    min = 1000;
    max = 2000;
  } else if (len < 200) {
    min = 1500;
    max = 3000;
  } else {
    min = 2000;
    max = 4000;
  }
  const delay = Math.floor(Math.random() * (max - min)) + min;
  return new Promise((resolve) => setTimeout(resolve, delay));
}

/**
 * Normalize escalation category and produce a concise, actionable explanation
 * explaining WHAT happened and WHY human intervention is needed.
 */
export function normalizeEscalationDetails({ reason, category, sentiment, customerMessage } = {}) {
  const rawReason = String(reason || "").trim();
  const rawCategory = String(category || "").trim().toLowerCase();
  const combined = `${rawCategory} ${rawReason} ${String(customerMessage || "")}`.toLowerCase();

  let normalizedCategory = "general";
  if (
    rawCategory === "refund_request" ||
    /refund|return|money back|exchange|استرجاع|استرداد/.test(combined)
  ) {
    normalizedCategory = "refund_request";
  } else if (
    rawCategory === "payment_issue" ||
    /payment|charged twice|overcharg|billing|instapay|vodafone|discrepancy|receipt|تحويل|دفع/.test(combined)
  ) {
    normalizedCategory = "payment_issue";
  } else if (
    rawCategory === "human_request" ||
    /human|manager|supervisor|real person|speak to someone|representative|موظف|خدمة عملاء|مدير/.test(combined)
  ) {
    normalizedCategory = "human_request";
  } else if (
    rawCategory === "legal_or_compliance" ||
    /lawyer|legal|sue|authorities|police|fraud|scam|report you|بلاغ|محامي|نصب/.test(combined)
  ) {
    normalizedCategory = "legal_or_compliance";
  } else if (
    rawCategory === "order_issue" ||
    /damaged|broken|wrong item|missing item|delayed|late delivery|never arrived|مكسور|تالف|متأخر|غلط/.test(combined)
  ) {
    normalizedCategory = "order_issue";
  } else if (
    rawCategory === "repeated_failure" ||
    /repeated|multiple attempts|unable to resolve|keep asking|still not fixed|failed/.test(combined)
  ) {
    normalizedCategory = "repeated_failure";
  } else if (
    rawCategory === "customer_frustration" ||
    sentiment === "urgent" ||
    sentiment === "negative" ||
    /angry|frustrated|unacceptable|terrible|worst|horrible|upset|complaint|غاضب|سيء/.test(combined)
  ) {
    normalizedCategory = "customer_frustration";
  }

  const genericReasonPattern = /^(escalated by ai|auto-escalated|needs attention|needs human attention|human handoff|escalated)$/i;
  let explanation = rawReason;

  if (!explanation || genericReasonPattern.test(explanation) || /^auto-escalated:\s*(negative|urgent)\s*sentiment/i.test(explanation)) {
    const defaultsByCategory = {
      refund_request: "Customer explicitly requested a refund or return that requires human review and approval.",
      payment_issue: "Customer reported a payment or billing issue that requires manual verification.",
      human_request: "Customer explicitly asked to speak with a human agent.",
      legal_or_compliance: "Customer raised a serious compliance or legal concern requiring immediate human attention.",
      order_issue: "Customer reported an order, delivery, or product quality issue that needs manual resolution.",
      repeated_failure: "AI was unable to fully resolve the customer's issue and handed off for human follow-up.",
      customer_frustration: "Customer expressed strong frustration or urgency and needs empathetic human follow-up.",
      general: "Customer message requires human review to provide an accurate resolution.",
    };
    explanation = defaultsByCategory[normalizedCategory] || defaultsByCategory.general;
  }

  // Keep concise and readable (<= 240 chars)
  if (explanation.length > 240) {
    explanation = `${explanation.slice(0, 237)}...`;
  }

  return { category: normalizedCategory, explanation };
}

/**
 * Mark a conversation as escalated to the human queue.
 *
 * Production Escalation Workflow:
 *  1. NEVER creates a new conversation — updates the existing conversation in place.
 *  2. Flags the exact triggering customer message (`messages.is_escalated`, category, explanation).
 *  3. Prevents duplicate escalation notifications if already escalated (idempotent).
 *  4. Marks conversation `ai_paused = TRUE` (4-hour auto-resume), `status = "needs_attention"`,
 *     `escalation_status = "open"`, `escalation_category`, `escalation_reason`, `escalation_message_id`, `escalated_at`.
 *  5. Persists a structured escalation record in `conversation_events` with urgency, category & triggering_message_id.
 *  6. Notifies the merchant ONCE through Sellora's existing notification infrastructure (`notify`).
 *
 * @param {string} conversationId
 * @param {string} reason - why the escalation happened
 * @param {string|null} [accountId]
 * @param {Object} [options] - { urgency, category, agent, customerName, contextSummary, triggeringMessageId, sentiment }
 */
export async function escalateToHuman(conversationId, reason, accountId = null, options = {}) {
  if (!conversationId) {
    return {
      success: false,
      escalated: false,
      alreadyEscalated: false,
      merchantNotified: false,
      error: "conversationId is required",
    };
  }

  try {
    const supabase = getSupabase();
    const urgency = options.urgency || "high";
    const agent = options.agent || "support";
    const contextSummary = options.contextSummary || null;
    const triggeringMessageId = options.triggeringMessageId || null;
    const nowIso = new Date().toISOString();

    const { category, explanation } = normalizeEscalationDetails({
      reason,
      category: options.category,
      sentiment: options.sentiment,
      customerMessage: contextSummary,
    });

    // 1. Fetch existing conversation for duplicate-escalation idempotency & tag preservation
    let existingConv = null;
    const { data: convData, error: convFetchErr } = await supabase
      .from("conversations")
      .select("id, account_id, ai_paused, status, tags, escalation_reason, escalation_status, escalation_message_id")
      .eq("id", conversationId)
      .maybeSingle();

    if (!convFetchErr && convData) {
      existingConv = convData;
    } else {
      // Fallback if migration 084 columns haven't been applied yet
      const { data: legacyConv } = await supabase
        .from("conversations")
        .select("id, account_id, ai_paused, status, tags, escalation_reason")
        .eq("id", conversationId)
        .maybeSingle();
      existingConv = legacyConv || null;
    }

    const resolvedAccountId = accountId || existingConv?.account_id || null;

    // 1b. Flag the exact triggering message in `messages` (best-effort if migration 084 applied)
    if (triggeringMessageId) {
      try {
        await supabase
          .from("messages")
          .update({
            is_escalated: true,
            escalation_category: category,
            escalation_reason: explanation,
            escalated_at: nowIso,
          })
          .eq("id", triggeringMessageId)
          .eq("conversation_id", conversationId);
      } catch (msgFlagErr) {
        console.warn("[AI-HELPERS] Message escalation flag warning:", msgFlagErr?.message);
      }
    }

    const alreadyOpenEscalation =
      existingConv?.status === "needs_attention" &&
      (existingConv?.ai_paused === true ||
        existingConv?.escalation_status === "open" ||
        existingConv?.escalation_status === "acknowledged");

    if (alreadyOpenEscalation) {
      // Idempotent: update triggering message reference if a new triggering message arrived,
      // but NEVER create a new conversation or send duplicate notifications.
      if (triggeringMessageId && existingConv?.escalation_message_id !== triggeringMessageId) {
        try {
          await supabase
            .from("conversations")
            .update({
              escalation_message_id: triggeringMessageId,
              escalation_reason: explanation,
              escalation_category: category,
              escalated_at: nowIso,
            })
            .eq("id", conversationId);
        } catch {
          // Ignore if migration 084 not yet applied
        }
      }
      return {
        success: true,
        escalated: true,
        alreadyEscalated: true,
        merchantNotified: false,
        category,
        explanation,
        triggeringMessageId,
      };
    }

    const fourHoursFromNow = new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString();
    const existingTags = Array.isArray(existingConv?.tags) ? existingConv.tags : [];
    const nextTags = Array.from(new Set([...existingTags, "escalated:ai"]));

    // 2. Persist conversation escalation state on the ORIGINAL conversation (never creates a new chat)
    const richUpdate = {
      ai_paused: true,
      ai_paused_until: fourHoursFromNow,
      escalation_reason: explanation,
      escalation_category: category,
      escalation_status: "open",
      escalation_message_id: triggeringMessageId,
      escalated_at: nowIso,
      escalation_acknowledged_at: null,
      escalation_acknowledged_by: null,
      escalation_resolved_at: null,
      escalation_resolved_by: null,
      status: "needs_attention",
      tags: nextTags,
    };

    let updateQuery = supabase.from("conversations").update(richUpdate).eq("id", conversationId);
    if (resolvedAccountId) {
      updateQuery = updateQuery.eq("account_id", resolvedAccountId);
    }

    let { error: updateErr } = await updateQuery;

    // Backward-compatible fallback if migration 084 columns are not yet in DB schema
    if (updateErr && /column .* does not exist|schema cache/i.test(updateErr.message || "")) {
      let legacyQuery = supabase
        .from("conversations")
        .update({
          ai_paused: true,
          ai_paused_until: fourHoursFromNow,
          escalation_reason: explanation,
          status: "needs_attention",
          tags: nextTags,
        })
        .eq("id", conversationId);
      if (resolvedAccountId) {
        legacyQuery = legacyQuery.eq("account_id", resolvedAccountId);
      }
      const fallbackRes = await legacyQuery;
      updateErr = fallbackRes.error;
    }

    if (updateErr) {
      console.error("[AI-HELPERS] escalateToHuman DB update failed:", updateErr.message);
      return {
        success: false,
        escalated: false,
        alreadyEscalated: false,
        merchantNotified: false,
        error: updateErr.message,
      };
    }

    // 3. Persist structured escalation event (audit trail + fallback metadata store)
    if (resolvedAccountId) {
      const { error: eventErr } = await supabase.from("conversation_events").insert({
        conversation_id: conversationId,
        account_id: resolvedAccountId,
        event_type: "escalated",
        metadata: {
          reason: explanation,
          category,
          urgency,
          agent,
          triggering_message_id: triggeringMessageId,
          context_summary: contextSummary,
          auto_resume_at: fourHoursFromNow,
        },
      });
      if (eventErr) {
        console.warn("[AI-HELPERS] conversation_events insert warning:", eventErr.message);
      }
    }

    // 4. Notify merchant ONCE using existing notification infrastructure
    let merchantNotified = false;
    if (resolvedAccountId) {
      try {
        const { notify } = await import("@/lib/notifications");
        const notifyRes = await notify({
          accountId: resolvedAccountId,
          type: "escalation",
          title: `Needs Attention (${urgency.toUpperCase()})`,
          message: `${options.customerName ? `${options.customerName}: ` : ""}${explanation}`,
          link: `/dashboard/conversations?id=${conversationId}`,
          data: {
            conversationId,
            triggeringMessageId,
            reason: explanation,
            category,
            urgency,
            agent,
          },
        });
        merchantNotified = Boolean(notifyRes?.success);
      } catch (notifyErr) {
        console.warn("[AI-HELPERS] Merchant notification failed:", notifyErr.message);
      }
    }

    console.log(
      `[AI-HELPERS] Conversation ${conversationId} escalated to human (category=${category}, msgId=${triggeringMessageId || "none"}, notified=${merchantNotified}): ${explanation}`
    );

    return {
      success: true,
      escalated: true,
      alreadyEscalated: false,
      merchantNotified,
      category,
      explanation,
      triggeringMessageId,
    };
  } catch (err) {
    console.error("[AI-HELPERS] escalateToHuman failed:", err.message);
    return {
      success: false,
      escalated: false,
      alreadyEscalated: false,
      merchantNotified: false,
      error: err.message,
    };
  }
}

/**
 * Track deflection: when an AI message is sent, mark the conversation
 * as "ai" (or "mixed" if a human has also replied). When a human replies,
 * update to "human" or "mixed".
 *
 * @param {string} conversationId
 * @param {"ai" | "human"} sender - who just sent a message
 */
export async function trackDeflection(conversationId, sender) {
  try {
    const supabase = getSupabase();
    const { data: conv } = await supabase
      .from("conversations")
      .select("resolved_by, first_ai_reply_at, first_human_reply_at")
      .eq("id", conversationId)
      .single();

    if (!conv) return;

    const now = new Date().toISOString();
    const updates = {};

    if (sender === "ai" && !conv.first_ai_reply_at) {
      updates.first_ai_reply_at = now;
    }
    if (sender === "human" && !conv.first_human_reply_at) {
      updates.first_human_reply_at = now;
    }

    // Update resolved_by only if not already set
    if (!conv.resolved_by) {
      // Don't set resolved_by yet — wait for the conversation to be closed
      // We just track first-reply times here
    } else if (conv.resolved_by === "ai" && sender === "human") {
      // Was AI-resolved but a human jumped in → mark as mixed
      updates.resolved_by = "mixed";
    } else if (conv.resolved_by === "human" && sender === "ai") {
      updates.resolved_by = "mixed";
    }

    if (Object.keys(updates).length > 0) {
      await supabase.from("conversations").update(updates).eq("id", conversationId);
    }
  } catch (err) {
    console.debug("[AI-HELPERS] trackDeflection failed:", err.message);
  }
}

/**
 * When a conversation is closed, compute its final resolved_by status
 * based on who replied. Call this from the conversations close API.
 *
 * @param {string} conversationId
 */
export async function finalizeDeflection(conversationId) {
  try {
    const supabase = getSupabase();
    const { data: conv } = await supabase
      .from("conversations")
      .select("first_ai_reply_at, first_human_reply_at, resolved_by")
      .eq("id", conversationId)
      .single();

    if (!conv) return;

    let resolvedBy = null;
    if (conv.first_ai_reply_at && !conv.first_human_reply_at) {
      resolvedBy = "ai";
    } else if (!conv.first_ai_reply_at && conv.first_human_reply_at) {
      resolvedBy = "human";
    } else if (conv.first_ai_reply_at && conv.first_human_reply_at) {
      resolvedBy = "mixed";
    }

    await supabase
      .from("conversations")
      .update({ resolved_by: resolvedBy })
      .eq("id", conversationId);
  } catch (err) {
    console.debug("[AI-HELPERS] finalizeDeflection failed:", err.message);
  }
}

/**
 * Send a fallback "human will help" message when all AI providers fail.
 *
 * @param {Object} params
 * @param {string} params.channel
 * @param {string} params.recipientId
 * @param {string} [params.phoneNumberId]
 * @param {string} [params.accessToken]
 * @param {string} [params.pageId]
 * @param {string} [params.businessName]
 */
export async function sendAiFailureFallback({
  channel,
  recipientId,
  phoneNumberId,
  accessToken,
  pageId,
  businessName = "us",
}) {
  const message = `Hi! I'm having trouble responding right now, but our team has been notified and a human will reach out to you shortly. Thanks for your patience! 🙏`;

  try {
    if (channel === "whatsapp") {
      const { sendWhatsAppMessage } = await import("@/lib/whatsapp");
      await sendWhatsAppMessage({
        to: recipientId,
        message,
        phoneNumberId,
        accessToken,
      });
    } else {
      const { sendMessage } = await import("@/lib/channels/meta");
      await sendMessage({
        recipientId,
        message,
        pageId,
        accessToken,
      });
    }
  } catch (err) {
    console.error("[AI-HELPERS] Failed to send AI failure fallback:", err.message);
  }
}
