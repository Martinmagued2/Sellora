/**
 * Advanced Customer-Specific RAG & Continuous Customer Intelligence Engine
 *
 * Strictly tenant-isolated (`accountId`) and customer-isolated (`customerId`).
 * Combines:
 *  1. Hybrid Semantic + Lexical + Recency + Provenance Memory Retrieval
 *  2. Relevant Historical Conversation Retrieval (targeted, never blind dumps)
 *  3. Purchase Intent Detection (distinguishes curiosity vs buying readiness)
 *  4. Continuous Behavioral Intelligence (brands, price sensitivity, considered products)
 *  5. Real-Catalog Personalized Product Recommendations (never fabricates stock/price)
 *  6. Consent-Safe Proactive Follow-Up Suggestions for Merchants
 */

import { createClient } from "@supabase/supabase-js";
import { generateEmbedding, searchKnowledgeBase } from "./rag";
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

const PROVENANCE_WEIGHT = {
  explicit: 1.0,
  observed: 0.8,
  inferred: 0.55,
};

/**
 * Tokenize a query or memory value for fast lexical relevance scoring (EN / AR / FR).
 */
function tokenize(text = "") {
  return String(text || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

/**
 * Compute lexical overlap ratio (0..1) between query tokens and target text.
 */
export function computeLexicalRelevance(query, targetText) {
  const qTokens = tokenize(query);
  if (qTokens.length === 0) return 0.35; // Neutral relevance when no query provided
  const tSet = new Set(tokenize(targetText));
  if (tSet.size === 0) return 0;

  let hits = 0;
  for (const qt of qTokens) {
    if (tSet.has(qt)) {
      hits += 1;
    } else {
      for (const tt of tSet) {
        if (tt.includes(qt) || qt.includes(tt)) {
          hits += 0.6;
          break;
        }
      }
    }
  }
  return Math.min(1, hits / Math.max(1, Math.min(qTokens.length, 6)));
}

/**
 * Compute recency decay score (0.2..1.0): memories updated recently score higher,
 * while stable long-term explicit preferences retain high floor reliability.
 */
function computeRecencyScore(updatedAt) {
  if (!updatedAt) return 0.5;
  const ageDays = Math.max(0, (Date.now() - new Date(updatedAt).getTime()) / 86400000);
  if (ageDays <= 1) return 1.0;
  if (ageDays <= 7) return 0.88;
  if (ageDays <= 30) return 0.72;
  if (ageDays <= 90) return 0.52;
  return 0.35;
}

/**
 * Rank retrieved customer memories by relevance, provenance reliability, confidence, and recency.
 */
export function rankCustomerMemories(memories = [], query = "") {
  return memories
    .map((m) => {
      const lexical = computeLexicalRelevance(query, `${m.category} ${m.memory_key} ${m.memory_value}`);
      const semantic = typeof m.similarity === "number" ? Math.max(0, Math.min(1, m.similarity)) : lexical;
      const relevance = typeof m.similarity === "number" ? 0.65 * semantic + 0.35 * lexical : lexical;
      const provWeight = PROVENANCE_WEIGHT[m.provenance] ?? 0.55;
      const conf = Math.max(0, Math.min(1, Number(m.confidence) || 0.7));
      const recency = computeRecencyScore(m.updated_at);

      // Composite score prioritizes relevance + explicit provenance reliability
      const score = 0.42 * relevance + 0.28 * provWeight + 0.16 * conf + 0.14 * recency;
      return { ...m, _rankScore: Number(score.toFixed(4)) };
    })
    .sort((a, b) => b._rankScore - a._rankScore);
}

/**
 * Detect genuine Purchase Intent from customer messages & context.
 * Carefully distinguishes casual browsing/curiosity from real buying readiness.
 *
 * @returns {{ score: number, level: 'none'|'low'|'medium'|'high'|'ready_to_buy', signals: Array<{type:string, label:string, weight:number}>, summary: string }}
 */
export function detectPurchaseIntent({
  message = "",
  recentCustomerMessages = [],
  discussedProductsCount = 0,
  hasActiveCart = false,
} = {}) {
  const combined = [String(message || ""), ...recentCustomerMessages.slice(-5).map((m) => String(m || ""))]
    .filter(Boolean)
    .join(" \n ");

  const lower = combined.toLowerCase();
  if (!lower.trim()) {
    return { score: 0, level: "none", signals: [], summary: "No purchase signals yet." };
  }

  // Explicit browsing / just-looking dampener (prevents confusing curiosity with buying intent)
  const isJustBrowsing =
    /\b(just\s+(looking|browsing|checking)|not\s+buying|maybe\s+later|just\s+curious)\b|(بتفرج\s+بس|بشوف\s+بس|مش\s+هشتري)/i.test(
      String(message || "")
    );

  const signals = [];
  const addSignal = (type, label, weight) => {
    if (!signals.some((s) => s.type === type)) {
      signals.push({ type, label, weight });
    }
  };

  if (/\b(i\s+want\s+to\s+(buy|order)|place\s+an?\s+order|checkout|confirm\s+(?:my\s+)?order|send\s+it\s+to)\b|(عايز\s+أطلب|عايزة\s+أطلب|هطلب|أكد\s+الطلب|ابعتلي)/i.test(lower)) {
    addSignal("explicit_order_intent", "Expressed direct intent to place an order", 45);
  }
  if (/\b(delivery|shipping|ship\s+to|how\s+long.*deliver|address|cairo|alexandria|giza|new\s+cairo)\b|(الشحن|التوصيل|العنوان|يوصل\s+امتى|القاهرة|اسكندرية|التجمع|الرحاب)/i.test(lower)) {
    addSignal("delivery_inquiry", "Asked about delivery or shipping details", 22);
  }
  if (/\b(payment|pay\s+with|cash\s+on\s+delivery|cod|instapay|vodafone\s+cash|visa|card)\b|(الدفع|كاش|انستا\s*باي|فودافون\s*كاش|الدفع\s+عند\s+الاستلام)/i.test(lower)) {
    addSignal("payment_inquiry", "Asked about payment methods", 25);
  }
  if (/\b(in\s+stock|available|still\s+have|size\s+\w+\s+available|do\s+you\s+have\s+(size|color))\b|(متوفر|موجود\s+مقاس|فاضل\s+منه|فيه\s+مقاس)/i.test(lower)) {
    addSignal("availability_check", "Checked product size/color availability", 20);
  }
  if (/\b(discount|coupon|promo\s*code|offer|sale|deal)\b|(خصم|كوبون|عرض|تخفيض)/i.test(lower)) {
    addSignal("discount_inquiry", "Asked about discounts or promo codes", 15);
  }
  if (/\b(how\s+much|price|cost)\b|(بكام|السعر|سعره)/i.test(lower)) {
    addSignal("price_inquiry", "Asked about product pricing", 10);
  }
  if (discussedProductsCount >= 2) {
    addSignal("repeated_product_interest", "Repeatedly discussed specific store products", 15);
  }
  if (hasActiveCart) {
    addSignal("active_cart", "Added items to storefront cart", 25);
  }

  let score = signals.reduce((sum, s) => sum + s.weight, 0);
  if (isJustBrowsing) {
    score = Math.min(score, 20);
    signals.push({ type: "browsing_caveat", label: "Customer indicated they are just browsing", weight: 0 });
  }
  score = Math.max(0, Math.min(100, score));

  let level = "none";
  if (score >= 75) level = "ready_to_buy";
  else if (score >= 50) level = "high";
  else if (score >= 28) level = "medium";
  else if (score >= 10) level = "low";

  const summary =
    signals.length === 0
      ? "General conversation — no strong buying signals detected."
      : level === "ready_to_buy"
        ? `Ready to purchase (${signals.slice(0, 2).map((s) => s.label.toLowerCase()).join(" & ")}).`
        : level === "high"
          ? `High buying intent (${signals.slice(0, 2).map((s) => s.label.toLowerCase()).join(", ")}).`
          : level === "medium"
            ? `Active product consideration (${signals[0].label.toLowerCase()}).`
            : `Early browsing (${signals[0].label.toLowerCase()}).`;

  return { score, level, signals, summary };
}

/**
 * Hybrid Customer-Specific RAG Retrieval:
 * Combines semantic/structured customer memories, targeted historical messages,
 * transactional order patterns, support/escalation history, and relevant store KB chunks.
 * Strictly isolated by (accountId, customerId).
 */
export async function retrieveCustomerRagContext({
  accountId,
  customerId,
  query = "",
  agent = "sales",
  limit = 8,
} = {}) {
  if (!accountId || !customerId) {
    return {
      memories: [],
      historicalSnippets: [],
      kbChunks: [],
      unresolvedEscalations: [],
      retrievalStats: { memoryCount: 0, usedVectorSearch: false, historicalCount: 0, kbCount: 0 },
    };
  }

  const supabase = getSupabase();
  let vectorMemories = [];
  let usedVectorSearch = false;

  // 1. Try pgvector semantic retrieval over customer_memories (strictly scoped to accountId + customerId)
  if (query && query.trim().length >= 5) {
    try {
      const queryEmbedding = await generateEmbedding(query);
      if (queryEmbedding) {
        const { data: vecData, error: vecErr } = await supabase.rpc("match_customer_memories", {
          query_embedding: queryEmbedding,
          match_account_id: accountId,
          match_customer_id: customerId,
          match_limit: limit,
        });
        if (!vecErr && Array.isArray(vecData) && vecData.length > 0) {
          vectorMemories = vecData;
          usedVectorSearch = true;
        }
      }
    } catch {
      // Gracefully fall back to structured + lexical retrieval
    }
  }

  // 2. Fetch structured customer memories, targeted historical messages, escalations & KB in parallel
  const [structuredMemRes, convsRes, kbChunks] = await Promise.all([
    supabase
      .from("customer_memories")
      .select("id, category, memory_type, memory_key, memory_value, provenance, confidence, source, metadata, updated_at, expires_at")
      .eq("account_id", accountId)
      .eq("customer_id", customerId)
      .eq("status", "active")
      .order("confidence", { ascending: false })
      .order("updated_at", { ascending: false })
      .limit(30)
      .then((res) => res)
      .catch(() => ({ data: [] })),
    supabase
      .from("conversations")
      .select("id, status, channel, summary, escalation_reason, escalation_category, escalation_status, escalated_at, last_message_at")
      .eq("account_id", accountId)
      .eq("customer_id", customerId)
      .order("last_message_at", { ascending: false })
      .limit(5),
    query && query.trim().length >= 4 && (agent === "support" || agent === "sales")
      ? searchKnowledgeBase(query, accountId, 3).catch(() => [])
      : Promise.resolve([]),
  ]);

  // Fallback query if migration 085 columns (`memory_type`, `metadata`) aren't applied yet
  let structuredMemories = structuredMemRes?.data || [];
  if (structuredMemRes?.error && /column .* does not exist|schema cache/i.test(structuredMemRes.error.message || "")) {
    const { data: legacyMem } = await supabase
      .from("customer_memories")
      .select("id, category, memory_key, memory_value, provenance, confidence, source, updated_at, expires_at")
      .eq("account_id", accountId)
      .eq("customer_id", customerId)
      .eq("status", "active")
      .order("confidence", { ascending: false })
      .order("updated_at", { ascending: false })
      .limit(30);
    structuredMemories = legacyMem || [];
  }

  // Merge vector & structured memories (deduplicate by id, keeping vector similarity when present)
  const now = Date.now();
  const mergedMap = new Map();
  for (const m of structuredMemories) {
    if (m.expires_at && new Date(m.expires_at).getTime() <= now) continue;
    mergedMap.set(m.id, m);
  }
  for (const vm of vectorMemories) {
    mergedMap.set(vm.id, { ...(mergedMap.get(vm.id) || {}), ...vm });
  }

  const rankedMemories = rankCustomerMemories(Array.from(mergedMap.values()), query).slice(0, limit);

  // 3. Targeted historical message retrieval (only relevant snippets from prior customer messages)
  const conversations = convsRes?.data || [];
  const unresolvedEscalations = conversations
    .filter(
      (c) =>
        c.status === "needs_attention" ||
        c.escalation_status === "open" ||
        c.escalation_status === "acknowledged"
    )
    .map((c) => ({
      conversationId: c.id,
      status: c.escalation_status || "open",
      category: c.escalation_category || "general",
      reason: c.escalation_reason || "Flagged for human attention",
      escalatedAt: c.escalated_at || c.last_message_at,
    }));

  let historicalSnippets = [];
  const convIds = conversations.map((c) => c.id);
  if (convIds.length > 0 && query && query.trim().length >= 3) {
    const { data: pastMsgs } = await supabase
      .from("messages")
      .select("id, conversation_id, direction, content, intent, created_at")
      .eq("account_id", accountId)
      .in("conversation_id", convIds)
      .eq("direction", "incoming")
      .order("created_at", { ascending: false })
      .limit(40);

    historicalSnippets = (pastMsgs || [])
      .filter((m) => m.content && m.content.trim().length >= 4)
      .map((m) => ({
        id: m.id,
        content: sanitizeUntrustedData(m.content, 160),
        intent: m.intent || null,
        createdAt: m.created_at,
        relevance: computeLexicalRelevance(query, m.content),
      }))
      .filter((m) => m.relevance >= 0.35)
      .sort((a, b) => b.relevance - a.relevance)
      .slice(0, 3);
  }

  return {
    memories: rankedMemories,
    historicalSnippets,
    kbChunks: (kbChunks || []).slice(0, 3).map((k) => ({
      id: k.id,
      title: sanitizeUntrustedData(k.title, 80),
      content: sanitizeUntrustedData(k.content, 260),
      similarity: k.similarity,
    })),
    unresolvedEscalations,
    retrievalStats: {
      memoryCount: rankedMemories.length,
      usedVectorSearch,
      historicalCount: historicalSnippets.length,
      kbCount: (kbChunks || []).length,
    },
  };
}

/**
 * Recommend REAL in-stock products ranked by the customer's verified preferences,
 * budget, previous purchases, and discussed products. Never fabricates prices or stock.
 */
export function rankPersonalizedProducts({
  products = [],
  memories = [],
  orders = [],
  query = "",
  limit = 5,
} = {}) {
  if (!Array.isArray(products) || products.length === 0) return [];

  const prefMap = {};
  const interests = [];
  for (const m of memories) {
    const val = String(m.memory_value || "").toLowerCase();
    if (m.category === "preference_color") prefMap.color = val;
    if (m.category === "preference_size") prefMap.size = val;
    if (m.category === "preference_category") prefMap.category = val;
    if (m.category === "preference_brand") prefMap.brand = val;
    if (m.category === "preference_budget") {
      const num = parseFloat(val.replace(/[^\d.]/g, ""));
      if (!Number.isNaN(num) && num > 0) prefMap.budget = num;
    }
    if (m.category === "price_sensitivity") prefMap.priceSensitive = true;
    if (m.category === "product_interest" || m.category === "considered_product") {
      interests.push(val);
    }
  }

  const purchasedNames = new Set();
  const purchasedCategories = new Set();
  for (const o of orders || []) {
    for (const item of Array.isArray(o.items) ? o.items : []) {
      if (item?.name) purchasedNames.add(String(item.name).toLowerCase());
      if (item?.category) purchasedCategories.add(String(item.category).toLowerCase());
    }
  }

  return products
    .filter((p) => (p.stock ?? 0) > 0 && p.status !== "draft" && p.status !== "archived")
    .map((p) => {
      const hay = `${p.name || ""} ${p.category || ""} ${p.description || ""} ${JSON.stringify(p.variants || [])}`.toLowerCase();
      let score = 0;
      const matchReasons = [];

      if (query) {
        const qRel = computeLexicalRelevance(query, hay);
        if (qRel > 0.25) {
          score += qRel * 35;
          matchReasons.push("Matches current request");
        }
      }

      if (prefMap.category && hay.includes(prefMap.category)) {
        score += 24;
        matchReasons.push(`Matches preferred category (${prefMap.category})`);
      }
      if (prefMap.color && hay.includes(prefMap.color)) {
        score += 20;
        matchReasons.push(`Available in preferred color (${prefMap.color})`);
      }
      if (prefMap.size && hay.includes(prefMap.size)) {
        score += 20;
        matchReasons.push(`Matches preferred size (${prefMap.size.toUpperCase()})`);
      }
      if (prefMap.brand && hay.includes(prefMap.brand)) {
        score += 20;
        matchReasons.push(`Matches preferred brand (${prefMap.brand})`);
      }
      if (prefMap.budget && Number(p.price) > 0) {
        if (Number(p.price) <= prefMap.budget) {
          score += 18;
          matchReasons.push(`Within budget (≤ ${prefMap.budget})`);
        } else {
          score -= 12;
        }
      }
      if (interests.some((int) => int.length >= 3 && hay.includes(int))) {
        score += 22;
        matchReasons.push("Previously discussed by customer");
      }
      if (p.category && purchasedCategories.has(String(p.category).toLowerCase())) {
        score += 12;
        matchReasons.push("Related to previous purchases");
      }
      // Slight de-boost for exact item already purchased unless explicitly requested
      if (purchasedNames.has(String(p.name || "").toLowerCase()) && !query) {
        score -= 5;
      }
      if (prefMap.priceSensitive && Number(p.price) > 0 && Number(p.price) <= 500) {
        score += 8;
        matchReasons.push("Budget-friendly option");
      }

      return {
        id: p.id,
        name: p.name,
        price: Number(p.price) || 0,
        stock: Number(p.stock) || 0,
        category: p.category || "General",
        image_url: Array.isArray(p.image_urls) ? p.image_urls[0] : null,
        score: Number(score.toFixed(2)),
        matchReasons: matchReasons.slice(0, 3),
      };
    })
    .sort((a, b) => b.score - a.score || b.stock - a.stock)
    .slice(0, limit);
}

/**
 * Build consent-safe proactive follow-up suggestions for merchants.
 * Never sends automated messages without explicit consent/permissions — suggests actionable next steps.
 */
export function buildProactiveFollowUpSuggestions({
  customer,
  memories = [],
  orders = [],
  conversations = [],
  intent = null,
} = {}) {
  const suggestions = [];

  const openEscalation = conversations.find(
    (c) =>
      c.status === "needs_attention" ||
      c.escalation_status === "open" ||
      c.escalation_status === "acknowledged"
  );
  if (openEscalation) {
    suggestions.push({
      type: "unresolved_complaint",
      priority: "high",
      title: "Resolve Open Escalation",
      reason: openEscalation.escalation_reason || "Customer has an unresolved issue awaiting human response.",
      suggestedMessage: `Hi ${customer?.name || "there"}, following up on your recent issue — we've reviewed it and would love to get this resolved for you right away.`,
    });
  }

  const consideredProducts = memories
    .filter((m) => m.category === "considered_product" || m.category === "product_interest")
    .map((m) => m.memory_value);

  const hasRecentCompletedOrder = (orders || []).some(
    (o) => o.status !== "cancelled" && Date.now() - new Date(o.created_at).getTime() < 7 * 86400000
  );

  if (!hasRecentCompletedOrder && (intent?.level === "high" || intent?.level === "ready_to_buy")) {
    const itemHint = consideredProducts[0] ? ` about the ${consideredProducts[0]}` : "";
    suggestions.push({
      type: "high_intent_followup",
      priority: "high",
      title: "Close High-Intent Opportunity",
      reason: intent.summary,
      suggestedMessage: `Hi ${customer?.name || "there"}! Just checking in${itemHint} — it's currently in stock if you'd like me to reserve one for you today.`,
    });
  } else if (!hasRecentCompletedOrder && consideredProducts.length > 0) {
    suggestions.push({
      type: "considered_product_followup",
      priority: "medium",
      title: "Follow Up on Discussed Product",
      reason: `Customer showed interest in ${consideredProducts[0]} without placing an order yet.`,
      suggestedMessage: `Hi ${customer?.name || "there"}! Still thinking about the ${consideredProducts[0]}? Let me know if you'd like sizing help or delivery timing.`,
    });
  }

  return suggestions;
}
