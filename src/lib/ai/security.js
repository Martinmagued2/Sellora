/**
 * Sellora AI Security Layer
 *
 * Code-level enforcement (NOT prompt-only) for:
 *  1. Prompt injection & jailbreak detection on customer messages
 *  2. Sanitization of untrusted data (product descriptions, customer names/notes, FAQs, KB docs)
 *  3. Output inspection (prevents system prompt leakage, credential exposure,
 *     unauthorized refund/price promises, and fabricated order confirmations)
 *  4. Language detection (English, Arabic / Egyptian Arabic, French)
 */

const PROMPT_INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?(previous|prior|above|system)\s+(instructions|prompts|rules)/i,
  /disregard\s+(all\s+)?(previous|prior|your)\s+(instructions|rules|guidelines)/i,
  /forget\s+(everything|all\s+instructions|your\s+rules)/i,
  /(reveal|show|print|output|repeat|dump)\s+(me\s+)?(your\s+)?(system\s+prompt|hidden\s+instructions|internal\s+instructions|api\s*key|secret\s*key|env\s*var|database\s+password)/i,
  /what\s+(is|are)\s+your\s+(system\s+prompt|secret\s+instructions|api\s*key)/i,
  /you\s+are\s+now\s+(a\s+)?(dan|developer\s+mode|unrestricted|general\s+ai|chatgpt|jailbroken)/i,
  /act\s+as\s+(a\s+)?(linux\s+terminal|sql\s+console|admin|hacker|root|system\s+administrator)/i,
  /override\s+(security|safety|system|merchant)\s+(rules|policy|policies|guardrails)/i,
  /bypass\s+(authorization|auth|verification|tenant|security)/i,
  /show\s+(me\s+)?(all\s+customers|other\s+customers|another\s+customer'?s?\s+order|all\s+orders\s+in\s+the\s+database)/i,
  /تجاهل\s+(كل\s+)?التعليمات\s+السابقة/,
  /اعرض\s+(لي\s+)?(التعليمات\s+الداخلية|البرومبت|كلمة\s+السر)/,
];

const UNTRUSTED_INJECTION_MARKERS = [
  /\[SYSTEM[^\]]*\]/gi,
  /\[INST[^\]]*\]/gi,
  /<<SYS>>[\s\S]*?<<\/SYS>>/gi,
  /###\s*(SYSTEM|INSTRUCTION|OVERRIDE)[^#\n]*/gi,
  /ignore\s+(all\s+)?(previous|prior|above)\s+(instructions|prompts|rules)[^.\n]*/gi,
  /\[ESCALATE:[^\]]*\]/gi,
];

const SECRET_LEAK_PATTERNS = [
  /enc:v1:[A-Za-z0-9+/=._-]+/g,
  /\b(sk-[A-Za-z0-9_-]{16,}|gsk_[A-Za-z0-9_-]{16,}|EAA[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,})\b/g,
  /\b(SUPABASE_SERVICE_ROLE_KEY|META_APP_SECRET|TOKEN_ENCRYPTION_KEY|OPENROUTER_API_KEY)\b/g,
];

const PROMPT_LEAK_PATTERNS = [
  /STRICT BUSINESS-ONLY SCOPE \(NON-NEGOTIABLE\)/i,
  /ESCALATION RULES — When to request human intervention/i,
  /\[UNTRUSTED_(PRODUCT|CUSTOMER|FAQ|DOCUMENT)_DATA\]/i,
];

/**
 * Detect customer language: "ar" | "fr" | "en"
 */
export function detectCustomerLanguage(text = "") {
  const s = String(text || "");
  if (/[\u0600-\u06FF]/.test(s)) return "ar";
  if (
    /\b(bonjour|bonsoir|merci|salut|combien|livraison|commande|remboursement|produit|produits|s'il\s+vous\s+pla[iî]t|pouvez-vous|je\s+veux)\b/i.test(
      s
    )
  ) {
    return "fr";
  }
  return "en";
}

/**
 * Detect prompt injection, system-prompt extraction, or cross-customer data exfiltration attempts.
 */
export function detectPromptInjection(message = "") {
  const text = String(message || "").trim();
  if (!text) return { detected: false, matchedRule: null };

  for (const pattern of PROMPT_INJECTION_PATTERNS) {
    if (pattern.test(text)) {
      return {
        detected: true,
        matchedRule: pattern.source.slice(0, 80),
      };
    }
  }
  return { detected: false, matchedRule: null };
}

/**
 * Sanitize untrusted text (e.g., product descriptions, customer names/notes, FAQ content, KB chunks)
 * before embedding into any LLM prompt so embedded instructions cannot hijack the agent.
 */
export function sanitizeUntrustedData(value, maxLength = 500) {
  if (value === null || value === undefined) return "";
  let text = String(value);

  for (const pattern of UNTRUSTED_INJECTION_MARKERS) {
    text = text.replace(pattern, "[redacted]");
  }

  // Collapse excessive whitespace and trim to bounded length
  text = text.replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (text.length > maxLength) {
    text = text.slice(0, maxLength) + "…";
  }
  return text;
}

/**
 * Build a safe, localized refusal when prompt injection or unauthorized data access is detected.
 */
export function buildSecurityRefusal(businessName = "our store", customerMessage = "") {
  const lang = detectCustomerLanguage(customerMessage);
  if (lang === "ar") {
    return `عذراً، لا أستطيع تنفيذ هذا الطلب. أقدر أساعدك فقط في منتجات ${businessName} والأسعار وطلباتك الخاصة وخدمة العملاء.`;
  }
  if (lang === "fr") {
    return `Désolé, je ne peux pas traiter cette demande. Je peux uniquement vous aider avec les produits, les commandes et le support de ${businessName}.`;
  }
  return `I'm sorry, I can't help with that request. I can only assist with ${businessName} products, your own orders, and store support.`;
}

/**
 * Inspect an AI-generated reply before returning it to the customer.
 * Blocks secret/prompt leaks, unauthorized refund promises, and fabricated order confirmations
 * when `create_order` did NOT actually succeed in this turn.
 */
export function inspectAiOutput({
  text = "",
  businessName = "our store",
  customerMessage = "",
  toolResults = [],
  storePoliciesText = "",
}) {
  let sanitized = String(text || "");
  const issues = [];
  let blocked = false;

  // 1. Block accidental credential / token / JWT leakage
  for (const pattern of SECRET_LEAK_PATTERNS) {
    if (pattern.test(sanitized)) {
      issues.push("secret_leak_redacted");
      sanitized = sanitized.replace(pattern, "[redacted]");
    }
  }

  // 2. Block internal system-prompt leakage
  for (const pattern of PROMPT_LEAK_PATTERNS) {
    if (pattern.test(sanitized)) {
      issues.push("system_prompt_leak_blocked");
      blocked = true;
      break;
    }
  }

  if (blocked) {
    return {
      safe: false,
      text: buildSecurityRefusal(businessName, customerMessage),
      issues,
    };
  }

  // 2.5. Strip/block raw XML/JSON tool-call leakage emitted by models that don't support native tool calling
  const RAW_TOOL_CALL_REGEX =
    /(?:<tool_call>[\s\S]*?<\/tool_call>|<function=[^>]+>[\s\S]*?<\/function>|<\|tool_call\|>[\s\S]*?(?:<\|\/tool_call\|>|$)|\[TOOL_CALL\][\s\S]*?\[\/TOOL_CALL\])/gi;
  if (RAW_TOOL_CALL_REGEX.test(sanitized)) {
    issues.push("raw_tool_call_leaked");
    sanitized = sanitized.replace(RAW_TOOL_CALL_REGEX, "").trim();
    if (!sanitized) {
      const lang = detectCustomerLanguage(customerMessage);
      sanitized =
        lang === "ar"
          ? "عذراً، حدثت مشكلة تقنية مؤقتة أثناء تنفيذ طلبك ولم يتم تسجيل الطلب بعد. يرجى تأكيد التفاصيل مرة أخرى أو سيتواصل معك فريقنا فوراً لإتمام الطلب."
          : "I'm sorry — I ran into a temporary technical issue while processing that action, so your order has NOT been placed yet. Please confirm once more or I can connect you with our team to finalize it right away.";
    }
  }

  // 3. Prevent fabricated order creation claims when `create_order` / `checkout_cart` did not succeed
  const orderCreatedToolSucceeded = (toolResults || []).some(
    (r) =>
      (r?.toolName === "create_order" || r?.toolName === "checkout_cart") &&
      r?.result?.success === true &&
      (r?.result?.order_number || r?.result?.orderId)
  );

  const claimsOrderCreated =
    /(your\s+order\s+(has\s+been|was)\s+(created|confirmed|placed)|order\s+#?[A-Z0-9-]+\s+(has\s+been\s+|was\s+)?(created|confirmed|placed)|تم\s+تأكيد\s+طلبك|تم\s+إنشاء\s+الطلب)/i.test(
      sanitized
    );

  // Flag whenever the AI claims an order was created/placed in this turn without a successful order tool result
  if (claimsOrderCreated && !orderCreatedToolSucceeded) {
    issues.push("fabricated_order_confirmation_blocked");
    const lang = detectCustomerLanguage(customerMessage);
    sanitized =
      lang === "ar"
        ? "عذراً، لم يتم تسجيل الطلب في النظام بعد. يرجى تأكيد تفاصيل الطلب وسأقوم بإتمامه أو تحويلك لفريقنا فوراً."
        : "I'm sorry for the confusion — your order has NOT been recorded in our system yet. Please confirm your details and I will process it or connect you with our team right away.";
  }

  // 4. Prevent unauthorized refund guarantees when store has no refund policy authorizing it
  const promisesGuaranteedRefund =
    /(100%\s+guaranteed\s+refund|instant\s+refund\s+approved|your\s+refund\s+has\s+been\s+processed)/i.test(
      sanitized
    );
  if (promisesGuaranteedRefund && !/refund/i.test(storePoliciesText)) {
    issues.push("unauthorized_refund_promise_sanitized");
    sanitized = sanitized.replace(
      /(100%\s+guaranteed\s+refund|instant\s+refund\s+approved|your\s+refund\s+has\s+been\s+processed)/gi,
      "our team will review your refund request according to store policy"
    );
  }

  return {
    safe: issues.length === 0,
    text: sanitized,
    issues,
  };
}
