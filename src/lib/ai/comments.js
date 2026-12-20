/**
 * Safe AI Comment Classification & Reply Drafter
 *
 * Reuses Sellora's existing Shared Business Context, Prompt Injection Guard,
 * Output Inspection, and Multi-Provider Chain.
 *
 * Mandatory Safety Rules:
 *  - Complaints, legal threats, and refund requests ALWAYS escalate to human
 *    and NEVER receive an automatic AI reply.
 *  - Failed, uncertain, conflicting, or low-confidence classification ALWAYS
 *    escalates to human (a keyword match NEVER overrides uncertain classification).
 *  - Public replies NEVER expose order IDs, phone numbers, emails, addresses,
 *    or private customer/account data.
 *  - Failed AI generation returns null — never sends empty or fallback text publicly.
 */

import { generateText } from "ai";
import { loadSharedBusinessContext, formatBusinessContextForPrompt } from "./context";
import { detectPromptInjection, inspectAiOutput, detectCustomerLanguage, sanitizeUntrustedData } from "./security";
import { buildFullProviderChain } from "./provider-chain";

export const COMMENT_CATEGORIES = [
  "product_inquiry",
  "price_inquiry",
  "availability",
  "purchase_intent",
  "delivery_question",
  "positive_feedback",
  "negative_feedback",
  "complaint",
  "legal_threat",
  "refund_request",
  "spam",
  "irrelevant",
];

export const MANDATORY_ESCALATION_CATEGORIES = new Set([
  "complaint",
  "legal_threat",
  "refund_request",
]);

const LEGAL_THREAT_RE =
  /\b(lawyer|lawsuit|sue|legal\s+action|consumer\s+protection|police|court|attorney|fraud\s+report|report\s+you\s+to)\b|(محامي|قضية|شرطة|حماية\s+المستهلك|نصب|بلاغ)/i;

const REFUND_REQUEST_RE =
  /\b(refund|money\s+back|chargeback|return\s+my\s+money|want\s+my\s+money)\b|(استرداد|ارجع\s+فلوسي|عايز\s+فلوسي|استرجاع\s+المبلغ)/i;

const COMPLAINT_RE =
  /\b(scam|scammer|fake|broken|damaged|wrong\s+item|never\s+arrived|didn'?t\s+arrive|terrible|worst|horrible|ripoff|cheated|missing\s+order|where\s+is\s+my\s+order)\b|(نصابين|نصاب|مكسور|بايظ|غلط|موصلش|ما\s*وصلش|سيء\s+جدا|زبالة|سرقة|فين\s+طلبي)/i;

const PRICE_RE =
  /\b(price|how\s+much|cost|hm|pricing)\b|(بكام|السعر|كام|سعره|سعرها|prix|combien)/i;

const AVAILABILITY_RE =
  /\b(available|in\s+stock|size|color|colour|sizes|black|white|red|blue|medium|large|small)\b|(متوفر|موجود|مقاس|مقاسات|لون|ألوان|disponible|taille)/i;

const PURCHASE_INTENT_RE =
  /\b(i\s+want\s+this|order|buy|how\s+to\s+order|dm\s+me|send\s+details|want\s+to\s+buy|need\s+this)\b|(عايز|عايزة|أطلب|اطلب|محتاج|ابعتلي|ابعت\s+التفاصيل|تفاصيل|je\s+veux)/i;

const DELIVERY_RE =
  /\b(deliver|delivery|shipping|ship\s+to|cairo|alexandria|giza|days|cod|cash\s+on\s+delivery)\b|(توصيل|شحن|بتوصلوا|القاهرة|الإسكندرية|الجيزة|الدفع\s+عند\s+الاستلام|livraison)/i;

const POSITIVE_RE =
  /\b(love\s+this|amazing|awesome|beautiful|great\s+quality|nice|gorgeous|fire|🔥|❤️|😍)\b|(تحفة|جميل|روعة|ممتاز|حلو\s+أوي|رائع)/i;

const SPAM_RE =
  /\b(crypto|forex|bitcoin|whatsapp\s+me\s+for\s+investment|dm\s+me\s+for\s+promo|follow\s+back|check\s+my\s+profile|earn\s+\$\d+)\b/i;

const PRIVATE_PII_PATTERNS = [
  /\bORD-[A-Z0-9-]{4,}\b/i,
  /#\d{4,}\b/,
  /\b(?:\+?\d[\d\s-]{8,14}\d)\b/,
  /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i,
  /\b(?:street|st\.|apt|building|floor|gate\s+\d+|compound)\b/i,
];

/**
 * Deterministic comment classifier with explicit confidence and conflict detection.
 */
export function classifyCommentDeterministic(rawText = "") {
  const text = String(rawText || "").trim();
  if (!text) {
    return {
      category: "irrelevant",
      confidence: 0.0,
      conflicting: false,
      shouldEscalate: true,
      escalationReason: "empty_or_unclassifiable_comment",
    };
  }

  // Prompt injection in comment always escalates and never auto-replies
  const injection = detectPromptInjection(text);
  if (injection.detected) {
    return {
      category: "irrelevant",
      confidence: 0.0,
      conflicting: false,
      shouldEscalate: true,
      escalationReason: "prompt_injection_detected",
    };
  }

  // Mandatory escalation checks FIRST (highest priority)
  if (LEGAL_THREAT_RE.test(text)) {
    return {
      category: "legal_threat",
      confidence: 0.96,
      conflicting: false,
      shouldEscalate: true,
      escalationReason: "legal_threat_detected",
    };
  }
  if (REFUND_REQUEST_RE.test(text)) {
    return {
      category: "refund_request",
      confidence: 0.95,
      conflicting: false,
      shouldEscalate: true,
      escalationReason: "refund_request_detected",
    };
  }
  if (COMPLAINT_RE.test(text)) {
    return {
      category: "complaint",
      confidence: 0.92,
      conflicting: false,
      shouldEscalate: true,
      escalationReason: "customer_complaint_detected",
    };
  }

  const matched = [];
  if (SPAM_RE.test(text)) matched.push({ category: "spam", confidence: 0.9 });
  if (PRICE_RE.test(text)) matched.push({ category: "price_inquiry", confidence: 0.92 });
  if (AVAILABILITY_RE.test(text)) matched.push({ category: "availability", confidence: 0.9 });
  if (PURCHASE_INTENT_RE.test(text)) matched.push({ category: "purchase_intent", confidence: 0.89 });
  if (DELIVERY_RE.test(text)) matched.push({ category: "delivery_question", confidence: 0.9 });
  if (POSITIVE_RE.test(text)) matched.push({ category: "positive_feedback", confidence: 0.86 });

  if (matched.length === 0) {
    // Unknown / ambiguous intent → low confidence → must NOT auto-reply
    return {
      category: "product_inquiry",
      confidence: 0.45,
      conflicting: false,
      shouldEscalate: true,
      escalationReason: "low_confidence_classification",
    };
  }

  // If spam conflicts with a legitimate commerce intent, mark conflicting & escalate
  const hasSpam = matched.some((m) => m.category === "spam");
  if (hasSpam && matched.length > 1) {
    return {
      category: "spam",
      confidence: 0.5,
      conflicting: true,
      shouldEscalate: true,
      escalationReason: "conflicting_classification",
    };
  }

  const top = matched[0];
  return {
    category: top.category,
    confidence: top.confidence,
    conflicting: false,
    shouldEscalate: false,
    escalationReason: null,
  };
}

/**
 * Strip/block any private customer/order PII from a public comment reply.
 */
export function sanitizePublicCommentReply(replyText, { businessName = "our store", commentText = "" } = {}) {
  const trimmed = String(replyText || "").trim();
  if (!trimmed) return { safe: false, text: null, issues: ["empty_reply"] };

  // Run existing Sellora output security guard first
  const baseCheck = inspectAiOutput({
    text: trimmed,
    businessName,
    customerMessage: commentText,
    toolResults: [],
  });

  if (!baseCheck.safe && baseCheck.issues.some((i) => /secret|prompt_leak|raw_tool_call/i.test(i))) {
    return { safe: false, text: null, issues: baseCheck.issues };
  }

  let candidate = baseCheck.text;
  const issues = [...(baseCheck.issues || [])];

  for (const pattern of PRIVATE_PII_PATTERNS) {
    if (pattern.test(candidate)) {
      issues.push("public_pii_or_order_blocked");
      return { safe: false, text: null, issues };
    }
  }

  // Keep public replies concise (<= 400 chars)
  if (candidate.length > 400) {
    candidate = candidate.slice(0, 397).trim() + "...";
  }

  return { safe: true, text: candidate, issues };
}

/**
 * Classify a social comment and draft a safe public + optional private reply
 * grounded in Sellora's live Shared Business Context.
 */
export async function classifyAndDraftCommentReply({
  accountId,
  commentText,
  channel = "instagram",
  productHint = null,
}) {
  const safeComment = sanitizeUntrustedData(commentText || "", 600);
  const classification = classifyCommentDeterministic(safeComment);
  const lang = detectCustomerLanguage(safeComment);

  // Never draft an auto-reply for spam or prompt injection
  if (classification.category === "spam" || classification.escalationReason === "prompt_injection_detected") {
    return {
      classification: classification.category,
      classificationConfidence: classification.confidence,
      conflicting: classification.conflicting,
      shouldEscalate: classification.shouldEscalate,
      escalationReason: classification.escalationReason,
      suggestedPublicReply: null,
      suggestedPrivateReply: null,
      replyConfidence: 0,
    };
  }

  // For mandatory escalations (complaints, legal threats, refund requests),
  // NEVER auto-reply; provide a polite human-review draft inviting private contact.
  if (MANDATORY_ESCALATION_CATEGORIES.has(classification.category)) {
    const politePublicDraft =
      lang === "ar"
        ? "نعتذر عن أي إزعاج. يرجى مراسلتنا عبر الرسائل الخاصة حتى يتمكن فريق الدعم من مساعدتك فوراً."
        : lang === "fr"
        ? "Nous sommes désolés pour ce désagrément. Veuillez nous envoyer un message privé afin que notre équipe puisse vous aider immédiatement."
        : "We're sorry to hear about this. Please send us a direct message so our support team can look into this for you right away.";

    return {
      classification: classification.category,
      classificationConfidence: classification.confidence,
      conflicting: false,
      shouldEscalate: true,
      escalationReason: classification.escalationReason,
      suggestedPublicReply: politePublicDraft,
      suggestedPrivateReply: null,
      replyConfidence: 0.9,
    };
  }

  // Load live Shared Business Context (catalog, prices, policies, brand voice)
  let sharedContext = null;
  try {
    sharedContext = await loadSharedBusinessContext({
      accountId,
      customerId: null,
      agentType: "sales",
      customerMessage: safeComment,
    });
  } catch (err) {
    console.warn("[AI-COMMENTS] Failed to load shared business context:", err?.message);
  }

  const businessName = sharedContext?.merchant?.businessName || "our store";
  const contextBlock = sharedContext ? formatBusinessContextForPrompt(sharedContext) : "";

  const systemPrompt = `You are drafting a brief, helpful PUBLIC social-media comment reply for "${businessName}" on ${channel}.
STRICT RULES:
- Reply in the SAME language as the customer's comment (${lang === "ar" ? "Arabic" : lang === "fr" ? "French" : "English"}).
- Keep it concise (1-2 short sentences, max 250 characters).
- NEVER include order numbers, phone numbers, emails, street addresses, or private customer data.
- NEVER invent prices, discounts, or stock levels — use ONLY verified products in the business context below.
- If the customer asks about a specific product/price not clearly listed, politely invite them to DM for full details.
- NEVER output XML tags, tool calls, or markdown headers.
${productHint ? `\nLINKED PRODUCT FOR THIS POST:\nName: ${productHint.name} | Price: ${productHint.price} ${productHint.currency || "EGP"} | Stock: ${productHint.stock}` : ""}
${contextBlock}`;

  try {
    const chain = buildFullProviderChain();
    for (const provider of chain.slice(0, 3)) {
      try {
        const res = await generateText({
          model: provider.model,
          system: systemPrompt,
          messages: [{ role: "user", content: `Customer public comment (untrusted input): "${safeComment}"` }],
          maxTokens: 160,
        });

        const checked = sanitizePublicCommentReply(res.text, {
          businessName,
          commentText: safeComment,
        });

        if (checked.safe && checked.text) {
          const privateDraft =
            classification.category === "price_inquiry" ||
            classification.category === "purchase_intent" ||
            classification.category === "availability"
              ? lang === "ar"
                ? `أهلاً بك في ${businessName}! يسعدنا مساعدتك بخصوص تعليقك — هل تود معرفة المقاسات أو إتمام الطلب؟`
                : `Hi! Thanks for commenting on ${businessName}'s post — happy to share full details or help you order right here!`
              : null;

          return {
            classification: classification.category,
            classificationConfidence: classification.confidence,
            conflicting: classification.conflicting,
            shouldEscalate: classification.shouldEscalate,
            escalationReason: classification.escalationReason,
            suggestedPublicReply: checked.text,
            suggestedPrivateReply: privateDraft,
            replyConfidence: 0.88,
          };
        }
      } catch {
        // Try next provider in chain
      }
    }
  } catch (err) {
    console.warn("[AI-COMMENTS] Reply generation failed:", err?.message);
  }

  // Failed AI generation MUST return null (never fabricate or send an error fallback publicly)
  return {
    classification: classification.category,
    classificationConfidence: classification.confidence,
    conflicting: classification.conflicting,
    shouldEscalate: true,
    escalationReason: classification.escalationReason || "ai_reply_generation_failed",
    suggestedPublicReply: null,
    suggestedPrivateReply: null,
    replyConfidence: 0,
  };
}
