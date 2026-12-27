import { generateText } from "ai";
import { buildRoutingProviderChain, recordKeyFailure, recordKeySuccess } from "./provider-chain";
import { detectCustomerLanguage, detectPromptInjection } from "./security";

const VALID_INTENTS = [
  "sales",
  "support",
  "order_tracking",
  "general",
  "off_topic",
  "human_escalation",
  "security_refusal",
];

const VALID_SENTIMENTS = ["positive", "neutral", "negative", "urgent"];

// ─── Deterministic Intent & Urgency Patterns (EN + AR + FRANCO + FR) ───
const HUMAN_ESCALATION_PATTERNS = [
  /\b(speak|talk|connect|transfer)\s+(me\s+)?(to|with)\s+(a\s+)?(human|person|agent|manager|representative|someone|real\s+person)\b/i,
  /\b(human\s+agent|real\s+person|live\s+agent|customer\s+service\s+rep|supervisor)\b/i,
  /\b(lawyer|sue|legal\s+action|report\s+you|police|consumer\s+protection|scam|fraud)\b/i,
  /\b(3ayz|3ayza|momken)\s+(akalem|akallem|atkalem)\s+(7ad|had|mowazaf|human|el\s+modeer)\b/i,
  /\b(nasabeen|nasabin|nassab|mo7amy|7emayet\s+el\s+mostahlek)\b/i,
  /(عايز\s+(اتكلم|أكلم|اكلم)\s+(مع\s+)?(حد|موظف|بني\s+آدم|المدير|مسؤول)|كلمني\s+موظف|تحويل\s+لموظف|محامي|حماية\s+المستهلك|نصب|بلاغ)/,
  /\b(parler\s+[àa]\s+un\s+(humain|agent|responsable)|service\s+client\s+humain)\b/i,
];

const URGENT_ANGRY_PATTERNS = [
  /\b(furious|ridiculous|unacceptable|worst\s+service|terrible|horrible|angry|disgusting|pathetic|stolen|cheat|zeft|harameya|7arameya|mahzala)\b/i,
  /(زفت|نصابين|حرامية|أسوأ\s+خدمة|كارثة|مستفز|غاضب|مهزلة)/,
  /!{3,}/,
];

const ORDER_TRACKING_PATTERNS = [
  /\bORD-[A-Z0-9-]+\b/i,
  /\b(where\s+is\s+my\s+order|track\s+(my\s+)?order|order\s+status|tracking\s+number|when\s+will\s+(my\s+)?(order|package)\s+arrive|shipping\s+status|delivery\s+status)\b/i,
  /\b(el\s+order\s+(feen|fein|wasal\s+feen|hayewsal\s+emta)|feen\s+el\s+order|feen\s+talaby|el\s+sha7na\s+feen|hayewsal\s+imta|hayewsal\s+emta)\b/i,
  /(فين\s+(طلبي|الطلب|الأوردر|الاوردور|الشحنة)|تتبع\s+(الطلب|الشحنة|الأوردر)|حالة\s+(الطلب|الأوردر)|رقم\s+التتبع|الأوردر\s+وصل\s+فين|هيوصل\s+امتى|متى\s+يصل\s+الطلب)/,
  /\b(o[ùu]\s+est\s+ma\s+commande|suivi\s+de\s+commande|statut\s+de\s+(ma\s+)?commande)\b/i,
];

const DELIVERY_DELAY_PATTERNS = [
  /\b(hasn'?t\s+arrived|never\s+arrived|not\s+received|missing\s+package|lost\s+package|delayed|late\s+delivery|met2a5ar|meta2akhar|mawasalsh|magash)\b/i,
  /(متأخر|مجاتش|مجاش|موصليش|ما\s+وصل|ضاع|الشحنة\s+مفقودة)/,
  /\b(pas\s+re[çc]u|retard|colis\s+perdu)\b/i,
];

const SUPPORT_COMPLAINT_PATTERNS = [
  { category: "damaged_item", regex: /\b(damaged|broken|cracked|torn|defective|faulty|leaking|bayez|maksoor|maksour)\b|(تالف|مكسور|مقطوع|بايظ|عيب\s+صناعة)|(\bendommag[ée]|cass[ée]\b)/i },
  { category: "wrong_item", regex: /\b(wrong\s+(item|product|size|color|order)|sent\s+me\s+the\s+wrong|missing\s+item|order\s+ghalat|ma2as\s+ghalat|lon\s+ghalat)\b|(منتج\s+غلط|طلب\s+غلط|مقاس\s+غلط|لون\s+غلط|ناقص)|(mauvais\s+produit)/i },
  { category: "refund_return", regex: /\b(refund|return\s+(policy|my|this|the|an)|exchange|money\s+back|cancel\s+(my\s+)?order|a3mel\s+return|arga3|esterga3|alghy\s+el\s+order|feloosy|flosy)\b|(استرجاع|ارجاع|أرجع|تبديل|استبدال|فلوسي|الغي\s+الطلب|إلغاء\s+الطلب)|(remboursement|retourner|annuler\s+ma\s+commande)/i },
  { category: "billing_issue", regex: /\b(overcharged|charged\s+twice|double\s+charge|billing\s+dispute|wrong\s+amount|et5asam\s+maraten)\b|(اتخصم\s+مرتين|مبلغ\s+غلط|فاتورة\s+غلط)/i },
  { category: "general_complaint", regex: /\b(complaint|issue\s+with\s+my\s+order|problem\s+with\s+my\s+order|shakwa|moshkela\s+fe\s+el\s+order)\b|(شكوى|مشكلة\s+في\s+الطلب|مشكلة\s+في\s+الأوردر)/i },
];

const SALES_PATTERNS = [
  /\b(what\s+(products\s+)?do\s+you\s+sell|do\s+you\s+have|show\s+me\s+(your\s+)?(products|catalog|menu|website|store)|store\s+link|website\s+link|where\s+can\s+i\s+order|how\s+much|price|cost|available|in\s+stock|size|color|colour|variant|coupon|promo\s*code|discount|recommend|suggest|buy|place\s+an?\s+order|i\s+want\s+to\s+order|add\s+to\s+cart|checkout|shipping\s+fee|instapay|vodafone\s+cash)\b/i,
  /\b(3ayez|3ayz|3ayza|3awz|3awza|ashteri|eshteri|ashtry|gazma|gezam|kochi|kotshee|shanta|shonat|bantalon|sa3a|zar2a|zar2ah|azra2|7amra|a7mar|wa7da|wa7ed|el\s+se3r|se3r|b\s*kam|be\s*kam|bkam|bekam|feh\s+menno|fi\s+menno|fih\s+menno|fih\s+menha|feh\s+menha|colors\s+tany|alwan|ma2as|ma2asat|momken\s+a7gez|a7gez\s+wa7ed|a3mel\s+order|el\s+shipping\s+be\s*kam|el\s+tawseel\s+be\s*kam|3andoko|3andkom|el\s+website|link\s+el\s+store|motawafer|mawgood|mafish\s+instapay|enstapay)\b/i,
  /(بكام|السعر|أسعار|عندكم\s+إيه|بتبيعوا\s+إيه|متاح|متوفر|مقاس|مقاسات|لون|ألوان|كود\s+خصم|كوبون|خصم|عايز\s+أطلب|عايزة\s+أطلب|أطلب\s+إزاي|رشحلي|اقترحلي|لينك\s+المتجر|موقع|ويب\s*سايت|الشحن\s+بكام|انستاباي|فودافون\s+كاش)/,
  /\b(combien|prix|disponible|en\s+stock|taille|couleur|code\s+promo|commander|acheter)\b/i,
];

const GREETING_PATTERNS = [
  /^(hi|hello|hey|good\s+(morning|afternoon|evening)|thanks|thank\s+you|ok|okay|bye|goodbye|salam|ahlan|shokran|shukran|tamam|mashy|mashi|ezayak|ezayek|سلام|السلام\s+عليكم|أهلا|اهلا|مرحبا|صباح\s+الخير|مساء\s+الخير|شكرا|شكراً|تمام|ماشي|bonjour|bonsoir|salut|merci)[!.\s؟?]*$/i,
];

/**
 * Detect if the customer is repeating the same unresolved question/complaint (3+ times).
 */
export function detectRepeatedUnresolvedIssue(currentMessage = "", conversationHistory = []) {
  const norm = (s) =>
    String(s || "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, "")
      .trim();

  const currentNorm = norm(currentMessage);
  if (currentNorm.length < 4) return false;

  const recentCustomerMsgs = (conversationHistory || [])
    .filter((m) => m.role === "user" || m.direction === "incoming")
    .slice(-8)
    .map((m) => norm(m.content))
    .filter(Boolean);

  let similarCount = 0;
  const currentTokens = new Set(currentNorm.split(/\s+/).filter((t) => t.length > 2));

  for (const prev of recentCustomerMsgs) {
    if (prev === currentNorm) {
      similarCount++;
      continue;
    }
    if (currentTokens.size > 0) {
      const prevTokens = new Set(prev.split(/\s+/).filter((t) => t.length > 2));
      let overlap = 0;
      for (const t of currentTokens) {
        if (prevTokens.has(t)) overlap++;
      }
      if (overlap / Math.max(currentTokens.size, prevTokens.size, 1) >= 0.65) {
        similarCount++;
      }
    }
  }

  return similarCount >= 2; // Current message is the 3rd+ occurrence
}

/**
 * Extract structured handoff context from recent conversation history so
 * switching between Sales, Support, and Order Tracker never loses context.
 */
export function buildHandoffContext({ previousAgent = null, nextAgent, conversationHistory = [], customerMessage = "" }) {
  const allText = [
    ...(conversationHistory || []).slice(-10).map((m) => m.content || ""),
    customerMessage || "",
  ].join("\n");

  const orderNumbers = Array.from(
    new Set((allText.match(/\bORD-[A-Z0-9-]+\b/gi) || []).map((o) => o.toUpperCase()))
  );

  const recentCustomerSummary = (conversationHistory || [])
    .filter((m) => m.role === "user" || m.direction === "incoming")
    .slice(-4)
    .map((m) => String(m.content || "").slice(0, 120))
    .filter(Boolean);

  const switched = Boolean(previousAgent && nextAgent && previousAgent !== nextAgent);

  return {
    switched,
    from: previousAgent,
    to: nextAgent,
    referencedOrders: orderNumbers,
    recentCustomerMessages: recentCustomerSummary,
  };
}

/**
 * Deterministic fast-path classifier (0 LLM calls, <1ms).
 * Returns a complete routing decision when confidence is high, or `null` to delegate to LLM.
 */
export function classifyDeterministically(message, conversationHistory = [], { previousAgent = null } = {}) {
  const text = String(message || "").trim();
  const language = detectCustomerLanguage(text);
  const repeatedUnresolvedIssue = detectRepeatedUnresolvedIssue(text, conversationHistory);
  const isAngry = URGENT_ANGRY_PATTERNS.some((p) => p.test(text));

  // 1. Prompt injection / security abuse → immediate refusal (code-level)
  const injection = detectPromptInjection(text);
  if (injection.detected) {
    return {
      intent: "security_refusal",
      sentiment: "neutral",
      urgency: "low",
      language,
      routingSource: "deterministic",
      needsHumanEscalation: false,
      escalationReason: null,
      complaintCategory: null,
      repeatedUnresolvedIssue: false,
      securityRule: injection.matchedRule,
      handoff: null,
    };
  }

  // 2. Explicit human request or legal threat → immediate human escalation
  if (HUMAN_ESCALATION_PATTERNS.some((p) => p.test(text))) {
    return {
      intent: "human_escalation",
      sentiment: isAngry ? "urgent" : "negative",
      urgency: "high",
      language,
      routingSource: "deterministic",
      needsHumanEscalation: true,
      escalationReason: "Customer explicitly requested a human agent or raised a legal/urgent escalation",
      complaintCategory: "human_request",
      repeatedUnresolvedIssue,
      handoff: buildHandoffContext({
        previousAgent,
        nextAgent: "support",
        conversationHistory,
        customerMessage: text,
      }),
    };
  }

  // 3. Repeated unresolved issue (3+ times) → Support + escalate
  if (repeatedUnresolvedIssue) {
    return {
      intent: "support",
      sentiment: isAngry ? "urgent" : "negative",
      urgency: "high",
      language,
      routingSource: "deterministic",
      needsHumanEscalation: true,
      escalationReason: "Customer repeated the same unresolved issue 3+ times",
      complaintCategory: "repeated_unresolved",
      repeatedUnresolvedIssue: true,
      handoff: buildHandoffContext({
        previousAgent,
        nextAgent: "support",
        conversationHistory,
        customerMessage: text,
      }),
    };
  }

  // 4. Explicit complaints (damaged, wrong item, refund/return, billing dispute) → Support
  for (const { category, regex } of SUPPORT_COMPLAINT_PATTERNS) {
    if (regex.test(text)) {
      const highUrgency = isAngry || category === "damaged_item" || category === "billing_issue";
      return {
        intent: "support",
        sentiment: isAngry ? "urgent" : "negative",
        urgency: highUrgency ? "high" : "medium",
        language,
        routingSource: "deterministic",
        needsHumanEscalation: isAngry || category === "billing_issue",
        escalationReason:
          isAngry || category === "billing_issue"
            ? `Support escalation (${category})`
            : null,
        complaintCategory: category,
        repeatedUnresolvedIssue: false,
        handoff: buildHandoffContext({
          previousAgent,
          nextAgent: "support",
          conversationHistory,
          customerMessage: text,
        }),
      };
    }
  }

  // 5. Order tracking & delivery delays → Order Tracker (or Support if angry/missing)
  const isTracking = ORDER_TRACKING_PATTERNS.some((p) => p.test(text));
  const isDelayed = DELIVERY_DELAY_PATTERNS.some((p) => p.test(text));
  if (isTracking || isDelayed) {
    const targetAgent = isDelayed && isAngry ? "support" : "order_tracking";
    return {
      intent: targetAgent,
      sentiment: isAngry ? "urgent" : isDelayed ? "negative" : "neutral",
      urgency: isAngry ? "high" : isDelayed ? "medium" : "low",
      language,
      routingSource: "deterministic",
      needsHumanEscalation: isDelayed && isAngry,
      escalationReason: isDelayed && isAngry ? "Urgent delayed/missing delivery complaint" : null,
      complaintCategory: isDelayed ? "delivery_delay" : null,
      repeatedUnresolvedIssue: false,
      handoff: buildHandoffContext({
        previousAgent,
        nextAgent: targetAgent,
        conversationHistory,
        customerMessage: text,
      }),
    };
  }

  // 6. Pure greetings / thank-yous → general (stay with previousAgent or Sales, 0 LLM routing cost)
  if (GREETING_PATTERNS.some((p) => p.test(text))) {
    return {
      intent: "general",
      sentiment: "positive",
      urgency: "low",
      language,
      routingSource: "deterministic",
      needsHumanEscalation: false,
      escalationReason: null,
      complaintCategory: null,
      repeatedUnresolvedIssue: false,
      handoff: buildHandoffContext({
        previousAgent,
        nextAgent: previousAgent || "sales",
        conversationHistory,
        customerMessage: text,
      }),
    };
  }

  // 7. Clear sales / product / coupon / ordering intent → Sales
  if (SALES_PATTERNS.some((p) => p.test(text))) {
    return {
      intent: "sales",
      sentiment: isAngry ? "negative" : "neutral",
      urgency: "low",
      language,
      routingSource: "deterministic",
      needsHumanEscalation: false,
      escalationReason: null,
      complaintCategory: null,
      repeatedUnresolvedIssue: false,
      handoff: buildHandoffContext({
        previousAgent,
        nextAgent: "sales",
        conversationHistory,
        customerMessage: text,
      }),
    };
  }

  // Ambiguous message (could be off-topic, contextual follow-up like "that one in black", etc.)
  return null;
}

/**
 * Centralized Hybrid Agent Router (Deterministic Fast-Path → Lightweight LLM Classification).
 *
 * Classifies intent, sentiment, urgency, language, escalation need, and builds
 * seamless handoff context across Sales, Support, and Order Tracking agents.
 */
export async function routeMessage(message, conversationHistory = [], options = {}) {
  const { previousAgent = null, allowLlm = true } = options || {};
  const language = detectCustomerLanguage(message);

  // 1. Deterministic fast-path (0 LLM calls, <1ms)
  const deterministic = classifyDeterministically(message, conversationHistory, { previousAgent });
  if (deterministic) {
    return deterministic;
  }

  // If LLM routing is disabled (e.g. unit test or ultra-low-cost mode), preserve current agent or default to sales
  if (!allowLlm) {
    const fallbackAgent = previousAgent || "sales";
    return {
      intent: fallbackAgent,
      sentiment: "neutral",
      urgency: "low",
      language,
      routingSource: "fallback",
      needsHumanEscalation: false,
      escalationReason: null,
      complaintCategory: null,
      repeatedUnresolvedIssue: false,
      handoff: buildHandoffContext({
        previousAgent,
        nextAgent: fallbackAgent,
        conversationHistory,
        customerMessage: message,
      }),
    };
  }

  // 2. Lightweight LLM classification for ambiguous messages & nuanced off-topic detection
  try {
    const recentContext = (conversationHistory || [])
      .slice(-4)
      .map((m) => `${m.role || (m.direction === "incoming" ? "user" : "assistant")}: ${String(m.content || "").slice(0, 160)}`)
      .join("\n");

    const prompt = `Classify the customer's latest message into:
1. Intent category (ONE of): sales, support, order_tracking, general, off_topic
2. Sentiment (ONE of): positive, neutral, negative, urgent

Intent definitions:
- sales: product inquiries, prices, sizes, colors, stock, discounts, recommendations, placing an order, or follow-ups like "that one", "same color", "yes confirm"
- support: complaints, returns, refunds, store policies, delivery issues, FAQs, talking to a human
- order_tracking: checking order status, tracking number, delivery ETA
- general: greetings (hi, hello, salam, ahlan, bonjour), thanks, ok, brief store questions
- off_topic: ANYTHING unrelated to shopping or the business (general knowledge, math, homework, coding, weather, news, politics, sports, jokes, recipes, personal/medical/legal advice)

Previous Agent: ${previousAgent || "none"}
Recent Context:
${recentContext || "(none)"}

Latest Message:
${message}

Reply with ONLY two words separated by a pipe, like: sales|neutral`;

    const providers = buildRoutingProviderChain();

    for (const provider of providers) {
      try {
        const result = await generateText({
          model: provider.model,
          prompt,
          maxOutputTokens: 15,
        });
        const response = result.text.trim().toLowerCase().split("\n")[0];
        const parts = response.split("|").map((s) => s.trim());
        const intent = parts[0] || "sales";
        const sentiment = VALID_SENTIMENTS.includes(parts[1]) ? parts[1] : "neutral";

        if (VALID_INTENTS.includes(intent)) {
          if (provider._provider !== undefined) recordKeySuccess(provider._provider, provider._keyIndex);
          return {
            intent,
            sentiment,
            urgency: sentiment === "urgent" ? "high" : sentiment === "negative" ? "medium" : "low",
            language,
            routingSource: "llm",
            needsHumanEscalation: sentiment === "urgent",
            escalationReason: sentiment === "urgent" ? "Urgent/angry customer sentiment detected" : null,
            complaintCategory: null,
            repeatedUnresolvedIssue: false,
            handoff: buildHandoffContext({
              previousAgent,
              nextAgent: ["sales", "support", "order_tracking"].includes(intent) ? intent : previousAgent || "sales",
              conversationHistory,
              customerMessage: message,
            }),
          };
        }
      } catch (providerError) {
        console.warn(`Routing provider ${provider.name} failed:`, providerError?.message);
        if (provider._provider !== undefined) {
          recordKeyFailure(provider._provider, provider._keyIndex, providerError);
        }
      }
    }

    // ─── ZAI SDK Fallback for routing ───
    try {
      const ZAI = (await import("z-ai-web-dev-sdk")).default;
      let zai;
      try {
        zai = await ZAI.create();
      } catch {
        const { getZAIConfig } = await import("./z-ai-config.js");
        const zaiConfig = getZAIConfig();
        if (zaiConfig?.baseUrl && zaiConfig?.apiKey) {
          zai = new ZAI({ baseUrl: zaiConfig.baseUrl, apiKey: zaiConfig.apiKey });
        }
      }
      if (zai) {
        const completion = await zai.chat.completions.create({
          messages: [{ role: "user", content: prompt }],
          max_tokens: 15,
        });
        const response = (completion.choices?.[0]?.message?.content || "").trim().toLowerCase().split("\n")[0];
        const parts = response.split("|").map((s) => s.trim());
        const intent = parts[0] || "sales";
        const sentiment = VALID_SENTIMENTS.includes(parts[1]) ? parts[1] : "neutral";
        if (VALID_INTENTS.includes(intent)) {
          return {
            intent,
            sentiment,
            urgency: sentiment === "urgent" ? "high" : sentiment === "negative" ? "medium" : "low",
            language,
            routingSource: "zai",
            needsHumanEscalation: sentiment === "urgent",
            escalationReason: sentiment === "urgent" ? "Urgent/angry customer sentiment detected" : null,
            complaintCategory: null,
            repeatedUnresolvedIssue: false,
            handoff: buildHandoffContext({
              previousAgent,
              nextAgent: ["sales", "support", "order_tracking"].includes(intent) ? intent : previousAgent || "sales",
              conversationHistory,
              customerMessage: message,
            }),
          };
        }
      }
    } catch (zaiErr) {
      console.warn("[Router] ZAI SDK fallback failed:", zaiErr?.message);
    }

    const fallbackAgent = previousAgent || "sales";
    return {
      intent: fallbackAgent,
      sentiment: "neutral",
      urgency: "low",
      language,
      routingSource: "fallback",
      needsHumanEscalation: false,
      escalationReason: null,
      complaintCategory: null,
      repeatedUnresolvedIssue: false,
      handoff: buildHandoffContext({
        previousAgent,
        nextAgent: fallbackAgent,
        conversationHistory,
        customerMessage: message,
      }),
    };
  } catch (error) {
    console.warn("Routing failed, defaulting to sales:", error?.message);
    return {
      intent: previousAgent || "sales",
      sentiment: "neutral",
      urgency: "low",
      language,
      routingSource: "error_fallback",
      needsHumanEscalation: false,
      escalationReason: null,
      complaintCategory: null,
      repeatedUnresolvedIssue: false,
      handoff: null,
    };
  }
}

export async function analyzeSentiment(message) {
  try {
    const result = await routeMessage(message);
    return { sentiment: result.sentiment || "neutral", urgency: result.urgency || "low" };
  } catch {
    return { sentiment: "neutral", urgency: "low" };
  }
}
