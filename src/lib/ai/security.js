/**
 * Sellora AI Security & Language Layer
 *
 * Code-level enforcement (NOT prompt-only) for:
 *  1. Prompt injection & jailbreak detection on customer messages
 *  2. Sanitization of untrusted data (product descriptions, customer names/notes, FAQs, KB docs)
 *  3. Strict customer-facing output inspection (blocks secrets, system prompts,
 *     tool/function names, raw JSON payloads, stack traces, technical errors,
 *     unauthorized refund promises, and fabricated order confirmations)
 *  4. Language detection: English ("en"), Arabic/Egyptian ("ar"),
 *     Franco-Arabic ("franco"), and French ("fr")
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
  /\[CREATE_ORDER:[^\]]*\]/gi,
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
  /CURRENT CONVERSATION STATE \(PERSISTENT/i,
];

// Franco-Arabic / Arabizi strong signals (Egyptian Arabic in Latin letters + numbers 2/3/5/7/8/9)
const FRANCO_DIGIT_WORDS =
  /\b([a-z]*[235789][a-z]+|[a-z]+[235789][a-z]*)\b/i;

const FRANCO_STRONG_WORDS =
  /\b(3ayz|3ayza|3awez|3awza|a3raf|a3mel|a7gez|a7eb|3andoko|3andkom|3andak|3andek|se3r|s3r|b\s*kam|be\s*kam|bkam|bekam|el\s+se3r|el\s+shipping|el\s+order|el\s+montag|el\s+tawseel|el\s+tawsil|feh\s+menno|fi\s+menno|fih\s+menno|momken|mumkin|shokran|shukran|tamam|mashy|mashi|ezayak|ezayek|ezay|izay|ezzay|ya\s+basha|ya\s+fandem|tab|tayeb|yalla|la2|la2a|aywa|ahlan|salam|walahi|wallahi|msh|mesh|keda|kda|hena|feen|fein|fien|imta|emta|amta|alwan|ma2as|ma2asat|maasat|gneh|geneh|tany|tani|wa7ed|wahed|etnen|etnein|ab3at|eb3at|hab3at|hanb3at|kalem|akalem|7ad|had|el\s+3enwan|3enwan|ra2am|tawseel|shahn|sha7n|erga3|estirga3|motawafer|mawgood|mawgoud)\b/i;

const FRANCO_STOP_EXCLUSIONS = /\b(h2o|b2b|b2c|mp3|mp4|3d|2d|4k|5g|24\/7|7\/24|w3c|v2|v3|ord-[a-z0-9]+)\b/gi;

/**
 * Detect customer language: "ar" | "franco" | "fr" | "en"
 */
export function detectCustomerLanguage(text = "") {
  const s = String(text || "");
  if (/[\u0600-\u06FF]/.test(s)) return "ar";

  // Check Franco-Arabic BEFORE French/English so Egyptian Arabizi is recognized cleanly
  const cleanedForFranco = s.replace(FRANCO_STOP_EXCLUSIONS, " ");
  if (FRANCO_STRONG_WORDS.test(cleanedForFranco)) {
    return "franco";
  }
  // Multiple Arabizi digit-letter tokens (e.g. "7elw gdn", "3mlt eh", "m3lesh")
  const digitMatches = cleanedForFranco.match(/\b(?:[a-z]{1,8}[235789][a-z]{1,8}|[235789][a-z]{2,8}|[a-z]{2,8}[235789])\b/gi) || [];
  if (digitMatches.length >= 2) {
    return "franco";
  }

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
  if (lang === "franco") {
    return `Ma3lesh, ma2darsh a3mel el talab da. Ana hena 3ashan asa3dak bas fe montagat ${businessName}, el as3ar, wel orders beta3tak. Te7eb asa3dak fe eh men el store?`;
  }
  if (lang === "fr") {
    return `Désolé, je ne peux pas traiter cette demande. Je peux uniquement vous aider avec les produits, les commandes et le support de ${businessName}.`;
  }
  return `I'm sorry, I can't help with that request. I can only assist with ${businessName} products, your own orders, and store support.`;
}

// Known internal tool & function names that MUST NEVER appear in customer-facing text (Phase 11)
const INTERNAL_TOOL_LINE_PATTERNS = [
  /^\s*(?:calling|executing|invoking|running|using\s+tool|tool\s+call|function\s+call)\s*[:\-]?\s*[a-z0-9_.-]+.*$/gim,
  /\b(?:calling|executing|invoking)\s+(?:get_product_details|search_products|recommend_products|personalized_recommendations|search_faq|search_knowledge_base|validate_coupon|list_active_coupons|calculate_cart_total|create_order|checkout_cart|get_customer_orders|get_order_status|get_store_info|record_support_issue|send_instagram_dm|send_facebook_dm|check_stock|add_to_cart|get_cart|save_customer_preference)\b[^.\n]*\.?/gi,
  /\{\s*["'](?:tool|toolName|function|action|status)["']\s*:[\s\S]*?\}/gi,
  /```(?:json|javascript|js|sql|bash|sh)?[\s\S]*?(?:"tool"|"toolName"|"product_id"|"order_id"|SELECT\s+|INSERT\s+|Error:)[\s\S]*?```/gi,
];

const TECHNICAL_ERROR_PATTERNS = [
  /\b(?:TypeError|ReferenceError|SyntaxError|RangeError|PostgrestError|ECONNREFUSED|ETIMEDOUT|SQLSTATE)\s*:[^\n]*/gi,
  /^\s*at\s+[A-Za-z0-9_$.<>]+\s+\([^)]+:\d+:\d+\)\s*$/gm,
  /\[(?:CREATE_ORDER|ESCALATE|INTERNAL_NOTE|DEBUG)[^\]]*\]/gi,
];

/**
 * Inspect and sanitize an AI-generated reply before returning it to the customer.
 * Blocks secret/prompt leaks, internal tool names, raw JSON payloads, stack traces,
 * unauthorized refund promises, and fabricated order confirmations.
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
  const lang = detectCustomerLanguage(customerMessage);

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

  // 2.5. Strip/block raw XML/JSON tool-call leakage emitted by models
  const RAW_TOOL_CALL_REGEX =
    /(?:<tool_call>[\s\S]*?<\/tool_call>|<function=[^>]+>[\s\S]*?<\/function>|<\|tool_call\|>[\s\S]*?(?:<\|\/tool_call\|>|$)|\[TOOL_CALL\][\s\S]*?\[\/TOOL_CALL\])/gi;
  if (RAW_TOOL_CALL_REGEX.test(sanitized)) {
    issues.push("raw_tool_call_leaked");
    sanitized = sanitized.replace(RAW_TOOL_CALL_REGEX, "").trim();
  }

  // 2.6. Phase 11 — Strip plain-text internal tool names, raw JSON tool payloads, and technical errors/stack traces
  for (const pat of INTERNAL_TOOL_LINE_PATTERNS) {
    if (pat.test(sanitized)) {
      issues.push("internal_tool_leak_stripped");
      sanitized = sanitized.replace(pat, "").trim();
    }
  }
  for (const pat of TECHNICAL_ERROR_PATTERNS) {
    if (pat.test(sanitized)) {
      issues.push("technical_error_stripped");
      sanitized = sanitized.replace(pat, "").trim();
    }
  }

  // 2.7. Clean stray multilingual tokenizer glitches (e.g., Cyrillic "Ай" injected mid-Arabic, or broken "مساعدة نفسي")
  if (/[\u0400-\u04FF\u4E00-\u9FFF]/.test(sanitized)) {
    issues.push("script_glitch_cleaned");
    sanitized = sanitized
      .replace(/لو\s*[\u0400-\u04FF]+/g, "لو حابب")
      .replace(/[\u0400-\u04FF\u4E00-\u9FFF]+/g, "")
      .replace(/\s{2,}/g, " ")
      .trim();
  }
  if (/مساعدة\s+نفسي/.test(sanitized)) {
    issues.push("script_glitch_cleaned");
    sanitized = sanitized.replace(/مساعدة\s+نفسي/g, "مساعدتك");
  }

  sanitized = sanitized.replace(/\n{3,}/g, "\n\n").trim();

  if (!sanitized && issues.length > 0) {
    sanitized =
      lang === "ar"
        ? "عذراً، حدثت مشكلة تقنية مؤقتة أثناء تنفيذ طلبك ولم يتم تسجيل الطلب بعد. يرجى تأكيد التفاصيل مرة أخرى أو سيتواصل معك فريقنا فوراً لإتمام الطلب."
        : lang === "franco"
        ? "Ma3lesh, 7asalet moshkela mo2akata w el order lesa matsaagelsh. Momken te2aked el details tany aw el team haytawasel ma3ak 3ala tool?"
        : "I'm sorry — I ran into a temporary issue while processing that action, so your order has NOT been placed yet. Please confirm once more or I can connect you with our team right away.";
  }

  // 3. Prevent fabricated order creation claims when `create_order` / `checkout_cart` did not succeed
  const orderCreatedToolSucceeded = (toolResults || []).some(
    (r) =>
      (r?.toolName === "create_order" || r?.toolName === "checkout_cart") &&
      r?.result?.success === true &&
      (r?.result?.order_number || r?.result?.orderId)
  );

  const claimsOrderCreated =
    /(your\s+order\s+(has\s+been|was)\s+(created|confirmed|placed)|order\s+#?[A-Z0-9-]+\s+(has\s+been\s+|was\s+)?(created|confirmed|placed)|تم\s+تأكيد\s+طلبك|تم\s+إنشاء\s+الطلب|el\s+order\s+et2aked)/i.test(
      sanitized
    );

  // Flag whenever the AI claims an order was created/placed in this turn without a successful order tool result
  if (claimsOrderCreated && !orderCreatedToolSucceeded) {
    issues.push("fabricated_order_confirmation_blocked");
    sanitized =
      lang === "ar"
        ? "عذراً، لم يتم تسجيل الطلب في النظام بعد. يرجى تأكيد تفاصيل الطلب وسأقوم بإتمامه أو تحويلك لفريقنا فوراً."
        : lang === "franco"
        ? "Ma3lesh, el order lesa matsaagelsh fe el system. Momken te2aked el details w ana ha3melo 3ala tool?"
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
