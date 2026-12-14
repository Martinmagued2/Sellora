/**
 * Proactive Agent Workflow Engine
 *
 * Supports three merchant-controlled proactive workflows:
 *  1. `abandoned_purchase`  — Customer discussed products / started cart and went inactive
 *  2. `unresolved_support`  — Open support issue / escalation awaiting confirmation or follow-up
 *  3. `sales_opportunity`   — Relevant in-stock recommendations based on verified customer memory
 *
 * Compliance & Safety Guarantees:
 *  - Quiet hours enforcement in the merchant's configured timezone.
 *  - Explicit marketing consent enforcement (NEVER defaults to true).
 *  - Meta 24-hour messaging window enforcement (WhatsApp, Instagram, Facebook).
 *  - Automatic cancellation if the customer already completed an order.
 *  - Cooldown & idempotency key protection (prevents duplicate follow-ups).
 *  - Retry scheduling on failed delivery; never falsely records `sent` on failure.
 */

import { createClient } from "@supabase/supabase-js";
import { sanitizeUntrustedData } from "./security";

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

export const DEFAULT_PROACTIVE_WORKFLOWS = [
  {
    workflow_type: "abandoned_purchase",
    name: "Abandoned Purchase Recovery",
    is_enabled: false,
    is_paused: false,
    inactivity_minutes: 60,
    cooldown_hours: 48,
    max_attempts: 2,
    quiet_hours_start: 22,
    quiet_hours_end: 9,
    timezone: "Africa/Cairo",
    require_marketing_consent: false, // Contextual cart reminder within 24h window
  },
  {
    workflow_type: "unresolved_support",
    name: "Unresolved Support Follow-up",
    is_enabled: false,
    is_paused: false,
    inactivity_minutes: 120,
    cooldown_hours: 24,
    max_attempts: 2,
    quiet_hours_start: 22,
    quiet_hours_end: 9,
    timezone: "Africa/Cairo",
    require_marketing_consent: false,
  },
  {
    workflow_type: "sales_opportunity",
    name: "Intelligent Sales Opportunities",
    is_enabled: false,
    is_paused: false,
    inactivity_minutes: 1440,
    cooldown_hours: 168,
    max_attempts: 1,
    quiet_hours_start: 22,
    quiet_hours_end: 9,
    timezone: "Africa/Cairo",
    require_marketing_consent: true, // Strictly requires verified marketing consent
  },
];

/**
 * Determine if `now` falls inside the merchant's quiet hours in their timezone.
 */
export function isWithinQuietHours(now = new Date(), startHour = 22, endHour = 9, timezone = "Africa/Cairo") {
  let localHour;
  try {
    const formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hour: "numeric",
      hour12: false,
    });
    localHour = Number(formatter.format(now)) % 24;
  } catch {
    localHour = now.getUTCHours();
  }

  if (startHour === endHour) return false;
  if (startHour > endHour) {
    // Overnight window, e.g. 22:00 → 09:00
    return localHour >= startHour || localHour < endHour;
  }
  return localHour >= startHour && localHour < endHour;
}

/**
 * Validate platform messaging window (24h Meta rule) and marketing consent.
 */
export function checkChannelMessagingEligibility({
  channel = "whatsapp",
  lastIncomingAt = null,
  hasMarketingConsent = false,
  requireMarketingConsent = true,
  isPromotional = false,
  now = new Date(),
}) {
  // 1. Marketing consent gate — NEVER defaults to true
  if (isPromotional && requireMarketingConsent && hasMarketingConsent !== true) {
    return {
      eligible: false,
      status: "skipped_consent",
      reason: "Customer does not have verified marketing consent.",
    };
  }

  // 2. Meta 24-hour customer service window for free-form messages
  const metaWindowChannels = ["whatsapp", "instagram", "facebook"];
  if (metaWindowChannels.includes(channel)) {
    if (!lastIncomingAt) {
      return {
        eligible: false,
        status: "skipped_window",
        reason: `No recent customer message timestamp for ${channel} 24-hour messaging window.`,
      };
    }
    const elapsedMs = now.getTime() - new Date(lastIncomingAt).getTime();
    const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;
    if (elapsedMs > TWENTY_FOUR_HOURS_MS) {
      return {
        eligible: false,
        status: "skipped_window",
        reason:
          channel === "whatsapp"
            ? "Outside WhatsApp 24-hour customer service window (requires approved Meta template)."
            : `Outside ${channel} 24-hour messaging window.`,
      };
    }
  }

  return { eligible: true, status: "eligible", reason: null };
}

/**
 * Evaluate all workflow eligibility & cancellation conditions before sending any proactive message.
 */
export function evaluateProactiveEligibility({
  workflow,
  candidate,
  recentRunsCount = 0,
  hasCompletedOrderSince = false,
  now = new Date(),
}) {
  if (!workflow?.is_enabled || workflow?.is_paused) {
    return {
      eligible: false,
      status: "cancelled",
      reason: workflow?.is_paused ? "Workflow is paused by merchant." : "Workflow is disabled.",
    };
  }

  // Automatic cancellation if customer already completed an order
  if (workflow.workflow_type === "abandoned_purchase" && hasCompletedOrderSince) {
    return {
      eligible: false,
      status: "skipped_completed_order",
      reason: "Customer already completed an order after the abandoned session.",
    };
  }

  // Quiet hours check
  if (
    isWithinQuietHours(
      now,
      workflow.quiet_hours_start ?? 22,
      workflow.quiet_hours_end ?? 9,
      workflow.timezone || "Africa/Cairo"
    )
  ) {
    return {
      eligible: false,
      status: "skipped_quiet_hours",
      reason: `Within merchant quiet hours (${workflow.quiet_hours_start}:00–${workflow.quiet_hours_end}:00 ${workflow.timezone || "Africa/Cairo"}).`,
    };
  }

  // Cooldown / frequency cap check
  if (recentRunsCount >= (workflow.max_attempts || 1)) {
    return {
      eligible: false,
      status: "skipped_cooldown",
      reason: `Customer already reached max proactive follow-ups (${workflow.max_attempts}) within cooldown window.`,
    };
  }

  // Channel window & consent check
  const isPromotional = workflow.workflow_type === "sales_opportunity";
  const channelCheck = checkChannelMessagingEligibility({
    channel: candidate.channel,
    lastIncomingAt: candidate.lastIncomingAt,
    hasMarketingConsent: candidate.hasMarketingConsent === true,
    requireMarketingConsent: workflow.require_marketing_consent !== false,
    isPromotional,
    now,
  });

  if (!channelCheck.eligible) {
    return channelCheck;
  }

  return { eligible: true, status: "eligible", reason: null };
}

/**
 * Generate a contextual, non-spammy proactive message (EN / AR / FR).
 * Never falsely claims a support issue is resolved or an order was placed.
 */
export function generateProactiveMessage({
  workflowType,
  businessName = "our store",
  customerName = "",
  productNames = [],
  language = "en",
  customTemplate = null,
}) {
  const safeStore = sanitizeUntrustedData(businessName, 80);
  const safeName = sanitizeUntrustedData(customerName, 50);
  const safeProducts = (productNames || []).map((p) => sanitizeUntrustedData(p, 60)).filter(Boolean);
  const productPhrase = safeProducts.length > 0 ? safeProducts.slice(0, 2).join(" & ") : null;

  if (customTemplate && customTemplate.trim()) {
    return customTemplate
      .replace(/\{\{customer_name\}\}/gi, safeName || "there")
      .replace(/\{\{business_name\}\}/gi, safeStore)
      .replace(/\{\{products\}\}/gi, productPhrase || "your selected items");
  }

  if (workflowType === "abandoned_purchase") {
    if (language === "ar") {
      return `أهلاً${safeName ? ` ${safeName}` : ""}! لاحظنا إنك كنت مهتم بـ ${productPhrase || "منتجاتنا"} في ${safeStore}. لو عندك أي سؤال عن المقاس أو السعر أو حابب تكمل الطلب، أنا موجود أساعدك فوراً.`;
    }
    if (language === "fr") {
      return `Bonjour${safeName ? ` ${safeName}` : ""} ! Vous avez récemment regardé ${productPhrase || "nos articles"} chez ${safeStore}. Si vous avez une question sur les tailles ou la livraison, je suis là pour vous aider.`;
    }
    return `Hi${safeName ? ` ${safeName}` : ""}! You were looking at ${productPhrase || "a few items"} from ${safeStore} earlier. If you have any questions about sizing, availability, or would like to complete your order, I'm here to help!`;
  }

  if (workflowType === "unresolved_support") {
    if (language === "ar") {
      return `أهلاً${safeName ? ` ${safeName}` : ""}، بنتابع معاك بخصوص استفسارك السابق مع ${safeStore}. هل ما زلت تحتاج مساعدة أو متابعة من فريقنا؟`;
    }
    if (language === "fr") {
      return `Bonjour${safeName ? ` ${safeName}` : ""}, nous faisons suite à votre demande chez ${safeStore}. Avez-vous encore besoin d'aide de la part de notre équipe ?`;
    }
    return `Hi${safeName ? ` ${safeName}` : ""}, just following up on your recent support conversation with ${safeStore}. Are you still waiting on help with this issue? Reply here and we'll continue right away.`;
  }

  // sales_opportunity
  if (language === "ar") {
    return `أهلاً${safeName ? ` ${safeName}` : ""}! بناءً على اهتماماتك في ${safeStore}، وفرنا ${productPhrase || "منتجات جديدة متاحة الآن"}. تحب أشاركك التفاصيل والأسعار؟`;
  }
  return `Hi${safeName ? ` ${safeName}` : ""}! Based on what you liked at ${safeStore}, ${productPhrase || "some matching items"} are currently in stock. Would you like me to share details and pricing?`;
}

/**
 * Execute a single proactive workflow run idempotently, recording every outcome
 * (`sent`, `skipped_*`, `failed`) in `proactive_workflow_runs`.
 */
export async function executeProactiveWorkflowRun({
  accountId,
  workflow,
  candidate,
  businessName = "our store",
  recentRunsCount = 0,
  hasCompletedOrderSince = false,
  deliverFn = null,
  dryRun = false,
  now = new Date(),
}) {
  if (!accountId || !workflow || !candidate) {
    return { success: false, error: "Missing required proactive workflow parameters" };
  }

  const dayKey = now.toISOString().slice(0, 10);
  const idempotencyKey = `proactive:${workflow.workflow_type}:${candidate.conversationId || candidate.customerId}:${dayKey}`;
  const supabase = getSupabase();

  // Duplicate prevention check
  const { data: existingRun } = await supabase
    .from("proactive_workflow_runs")
    .select("id, status")
    .eq("account_id", accountId)
    .eq("idempotency_key", idempotencyKey)
    .maybeSingle();

  if (existingRun) {
    return {
      success: true,
      duplicate: true,
      status: existingRun.status,
      runId: existingRun.id,
    };
  }

  const eligibility = evaluateProactiveEligibility({
    workflow,
    candidate,
    recentRunsCount,
    hasCompletedOrderSince,
    now,
  });

  const generatedMessage = generateProactiveMessage({
    workflowType: workflow.workflow_type,
    businessName,
    customerName: candidate.customerName,
    productNames: candidate.productNames,
    language: candidate.language || "en",
    customTemplate: workflow.message_template,
  });

  if (dryRun) {
    return {
      success: true,
      dryRun: true,
      eligible: eligibility.eligible,
      status: eligibility.status,
      reason: eligibility.reason,
      previewMessage: generatedMessage,
    };
  }

  if (!eligibility.eligible) {
    const { data: skipped } = await supabase
      .from("proactive_workflow_runs")
      .insert({
        workflow_id: workflow.id || null,
        account_id: accountId,
        customer_id: candidate.customerId || null,
        conversation_id: candidate.conversationId || null,
        idempotency_key: idempotencyKey,
        workflow_type: workflow.workflow_type,
        channel: candidate.channel || null,
        status: eligibility.status,
        skip_reason: eligibility.reason,
        completed_at: now.toISOString(),
      })
      .select("id")
      .maybeSingle();

    return {
      success: true,
      sent: false,
      status: eligibility.status,
      reason: eligibility.reason,
      runId: skipped?.id || null,
    };
  }

  // Attempt real channel delivery via caller-provided deliverFn
  let deliveryError = null;
  if (typeof deliverFn === "function") {
    try {
      const delRes = await deliverFn({
        channel: candidate.channel,
        recipientId: candidate.recipientId,
        message: generatedMessage,
        conversationId: candidate.conversationId,
      });
      if (delRes && delRes.success === false) {
        deliveryError = delRes.error || "Channel delivery returned failure";
      }
    } catch (err) {
      deliveryError = err.message || "Channel delivery threw an error";
    }
  } else {
    deliveryError = "No channel delivery handler configured";
  }

  const finalStatus = deliveryError ? "failed" : "sent";
  const nextRetryAt = deliveryError ? new Date(now.getTime() + 30 * 60 * 1000).toISOString() : null;

  const { data: runRecord } = await supabase
    .from("proactive_workflow_runs")
    .insert({
      workflow_id: workflow.id || null,
      account_id: accountId,
      customer_id: candidate.customerId || null,
      conversation_id: candidate.conversationId || null,
      idempotency_key: idempotencyKey,
      workflow_type: workflow.workflow_type,
      channel: candidate.channel || null,
      status: finalStatus,
      generated_message: generatedMessage,
      error_message: deliveryError,
      next_retry_at: nextRetryAt,
      completed_at: deliveryError ? null : now.toISOString(),
    })
    .select("id")
    .maybeSingle();

  return {
    success: !deliveryError,
    sent: !deliveryError,
    status: finalStatus,
    error: deliveryError,
    nextRetryAt,
    message: generatedMessage,
    runId: runRecord?.id || null,
  };
}
