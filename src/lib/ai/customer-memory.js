/**
 * Persistent Customer Intelligence & Structured Memory Service
 *
 * Capabilities:
 *  - Structured memory records with category, key, value, provenance
 *    (`explicit` | `observed` | `inferred`), confidence (0..1), source, and TTL.
 *  - Conflict resolution: explicit customer statements & corrections supersede
 *    inferred/older preferences; low-confidence inferences NEVER overwrite explicit facts.
 *  - Strict tenant isolation (`account_id`) & customer ownership (`customer_id`).
 *  - Blocks storage of passwords, tokens, credit cards, CVVs, or API keys.
 *  - Selective, agent-scoped retrieval integrated into Shared Business Context.
 */

import { createClient } from "@supabase/supabase-js";
import { sanitizeUntrustedData, detectCustomerLanguage } from "./security";
import { generateEmbedding } from "./rag";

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

export const MEMORY_CATEGORIES = [
  "preference_category",
  "preference_color",
  "preference_size",
  "preference_style",
  "preference_budget",
  "preference_language",
  "preference_brand",
  "price_sensitivity",
  "communication_preference",
  "purchase_pattern",
  "product_interest",
  "considered_product",
  "repeated_question",
  "buying_intent",
  "unresolved_issue",
  "complaint_history",
  "conversation_fact",
];

const AGENT_MEMORY_CATEGORIES = {
  sales: [
    "preference_category",
    "preference_color",
    "preference_size",
    "preference_style",
    "preference_budget",
    "preference_language",
    "preference_brand",
    "price_sensitivity",
    "purchase_pattern",
    "product_interest",
    "considered_product",
    "buying_intent",
  ],
  support: [
    "unresolved_issue",
    "complaint_history",
    "preference_language",
    "communication_preference",
    "repeated_question",
    "conversation_fact",
  ],
  order_tracking: [
    "preference_language",
    "unresolved_issue",
    "purchase_pattern",
  ],
};

export const CATEGORY_TO_MEMORY_TYPE = {
  preference_category: "long_term",
  preference_color: "long_term",
  preference_size: "long_term",
  preference_style: "long_term",
  preference_budget: "long_term",
  preference_language: "long_term",
  preference_brand: "long_term",
  communication_preference: "long_term",
  purchase_pattern: "transactional",
  unresolved_issue: "interaction",
  complaint_history: "interaction",
  repeated_question: "interaction",
  conversation_fact: "short_term",
  product_interest: "behavioral",
  considered_product: "behavioral",
  price_sensitivity: "behavioral",
  buying_intent: "behavioral",
};

const PROVENANCE_RANK = {
  inferred: 1,
  observed: 2,
  explicit: 3,
};

const SENSITIVE_VALUE_PATTERNS = [
  /\b(?:\d[ -]*?){13,19}\b/, // Credit card numbers
  /\b(cvv|cvc|pin|password|passcode|otp)\s*[:=]?\s*\S+/i,
  /enc:v1:[A-Za-z0-9+/=._-]+/,
  /\b(sk-[A-Za-z0-9_-]{16,}|EAA[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]{15,}\.)/,
];

/**
 * Reject secrets, passwords, tokens, or payment card numbers from ever entering customer memory.
 */
export function containsSensitiveMemoryData(value) {
  const text = String(value || "");
  return SENSITIVE_VALUE_PATTERNS.some((p) => p.test(text));
}

/**
 * Deterministic extractor for explicit customer preferences & corrections (0 LLM calls).
 * Handles English, Arabic (Egyptian + MSA), and French.
 */
export function extractCustomerMemoriesFromMessage(message = "", catalogProducts = []) {
  const text = String(message || "").trim();
  if (!text || containsSensitiveMemoryData(text)) return [];

  const extracted = [];
  const isCorrection =
    /\b(actually|instead|not\s+\w+\s+anymore|changed\s+my|correction|prefer\s+.+\s+now)\b|(لا\s+مش|غيرت|بدل|مش\s+.+\s+دلوقتي)/i.test(
      text
    );

  // 1. Color preferences (EN + AR + Franco-Arabic)
  const colorMap = [
    { regex: /\b(prefer|like|love|want|wear|3ayz|3ayza|ba7eb)\b[^.?!]{0,30}\b(black|white|navy|blue|red|green|beige|grey|gray|brown|pink|olive|eswed|aswad|abyad|azra2|a7mar|a5dar|bonny)\b/i, group: 2 },
    { regex: /(بحب|بفضل|عايز|عايزة)\s+(اللون\s+)?(الأسود|اسود|الأبيض|ابيض|كحلي|أزرق|ازرق|أحمر|احمر|أخضر|اخضر|بيج|رمادي|بني)/, group: 3 },
  ];
  for (const { regex, group } of colorMap) {
    const m = text.match(regex);
    if (m && m[group]) {
      extracted.push({
        category: "preference_color",
        memoryKey: "preferred_color",
        memoryValue: m[group].toLowerCase(),
        provenance: "explicit",
        confidence: isCorrection ? 0.98 : 0.95,
        source: isCorrection ? "customer_correction" : "customer_message",
      });
      break;
    }
  }

  // 2. Size preferences (clothing XS-XXL, full words like "medium", Arabic sizes, or shoe sizes 36-46)
  const SIZE_NORMALIZE = {
    "extra extra small": "XXS",
    "extra small": "XS",
    "x-small": "XS",
    small: "S",
    سمول: "S",
    medium: "M",
    med: "M",
    ميديم: "M",
    وسط: "M",
    large: "L",
    لارج: "L",
    "extra large": "XL",
    "x-large": "XL",
    "اكس لارج": "XL",
    "إكس لارج": "XL",
    "extra extra large": "XXL",
    "xx-large": "XXL",
  };
  const sizeMatch =
    text.match(
      /\b(?:my\s+size\s+is|i\s+wear|i\s+prefer\s+(?:size\s+)?|prefer\s+size|size|ma2asy|ma2as|maas)\s*[:=]?\s*(extra\s+extra\s+large|extra\s+extra\s+small|extra\s+small|extra\s+large|xx-large|x-small|x-large|small|medium|med|large|XXS|XS|S|M|L|XL|XXL|2XL|3XL|3[6-9]|4[0-6])\b/i
    ) ||
    text.match(/(?:مقاسي|مقاس)\s*[:=]?\s*(اكس\s*لارج|إكس\s*لارج|سمول|ميديم|لارج|وسط|XS|S|M|L|XL|XXL|3[6-9]|4[0-6])/i);
  if (sizeMatch && sizeMatch[1]) {
    const rawSize = sizeMatch[1].trim().toLowerCase().replace(/\s+/g, " ");
    const normalizedSize = SIZE_NORMALIZE[rawSize] || sizeMatch[1].trim().toUpperCase();
    extracted.push({
      category: "preference_size",
      memoryKey: "preferred_size",
      memoryValue: normalizedSize,
      provenance: "explicit",
      confidence: isCorrection ? 0.98 : 0.95,
      source: isCorrection ? "customer_correction" : "customer_message",
    });
  }

  // 3. Budget preferences
  const budgetMatch =
    text.match(/\b(?:budget\s+(?:is|around|under)|under|max(?:imum)?)\s*(\d{2,6})\s*(EGP|USD|SAR|AED|جنيه)?\b/i) ||
    text.match(/(?:ميزانيتي|في\s+حدود|بحد\s+أقصى)\s*(\d{2,6})\s*(جنيه|EGP)?/i);
  if (budgetMatch && budgetMatch[1]) {
    const amount = budgetMatch[1];
    const unit = budgetMatch[2] || "EGP";
    extracted.push({
      category: "preference_budget",
      memoryKey: "budget_ceiling",
      memoryValue: `${amount} ${unit}`,
      provenance: "explicit",
      confidence: isCorrection ? 0.98 : 0.92,
      source: isCorrection ? "customer_correction" : "customer_message",
    });
  }

  // 4. Price sensitivity & style preferences (inferred/explicit)
  if (
    /\b(affordable|cheap|cheaper|budget[-\s]?friendly|inexpensive|lowest\s+price|best\s+deal)\b|(رخيص|سعر\s+مناسب|ارخص|أرخص|على\s+قد\s+الايد)/i.test(
      text
    )
  ) {
    extracted.push({
      category: "price_sensitivity",
      memoryKey: "price_sensitivity",
      memoryValue: "Prefers affordable / budget-friendly options",
      provenance: "inferred",
      confidence: 0.78,
      source: "customer_message",
    });
  }

  const styleMatch = text.match(
    /\b(casual|formal|sporty|running|minimalist|classic|streetwear|elegant|vintage|leather|cotton|silk)\b/i
  );
  if (styleMatch && styleMatch[1]) {
    extracted.push({
      category: "preference_style",
      memoryKey: "preferred_style",
      memoryValue: styleMatch[1].toLowerCase(),
      provenance: "inferred",
      confidence: 0.75,
      source: "customer_message",
    });
  }

  // 5. Discussed / considered products from the store's real catalog
  if (Array.isArray(catalogProducts) && catalogProducts.length > 0) {
    const lowerText = text.toLowerCase();
    for (const prod of catalogProducts.slice(0, 40)) {
      const pName = String(prod?.name || "").trim();
      if (pName.length >= 4 && lowerText.includes(pName.toLowerCase())) {
        extracted.push({
          category: "considered_product",
          memoryKey: `product_${pName.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 40)}`,
          memoryValue: pName,
          provenance: "observed",
          confidence: 0.88,
          source: "customer_message",
        });
        break;
      }
    }
  }

  // 6. Language preference (observed from message)
  if (text.length >= 6) {
    const lang = detectCustomerLanguage(text);
    extracted.push({
      category: "preference_language",
      memoryKey: "communication_language",
      memoryValue: lang,
      provenance: "observed",
      confidence: 0.85,
      source: "customer_message",
    });
  }

  return extracted;
}

/**
 * Upsert a structured customer memory with conflict resolution & provenance priority.
 *
 * Conflict rules:
 *  - An `inferred` memory NEVER overwrites an existing `explicit` or `observed` memory.
 *  - A higher-or-equal provenance update with a new value marks the old memory `superseded`
 *    and creates the new active record.
 *  - Identical value refreshes `updated_at` and raises confidence to max(old, new).
 */
export async function upsertCustomerMemory({
  accountId,
  customerId,
  category,
  memoryKey,
  memoryValue,
  provenance = "inferred",
  confidence = 0.8,
  source = "customer_message",
  expiresAt = null,
  sourceMessageId = null,
  metadata = null,
}) {
  if (!accountId || !customerId) {
    return { success: false, error: "accountId and customerId are required" };
  }
  if (!MEMORY_CATEGORIES.includes(category)) {
    return { success: false, error: `Invalid memory category: ${category}` };
  }
  if (!memoryKey || !memoryValue) {
    return { success: false, error: "memoryKey and memoryValue are required" };
  }
  if (containsSensitiveMemoryData(memoryValue)) {
    return { success: false, blocked: true, error: "Sensitive credentials/PII cannot be stored in customer memory" };
  }

  const safeValue = sanitizeUntrustedData(memoryValue, 250);
  const safeKey = sanitizeUntrustedData(memoryKey, 80).toLowerCase().replace(/\s+/g, "_");
  const clampedConfidence = Math.max(0, Math.min(1, Number(confidence) || 0.8));

  const supabase = getSupabase();

  // Check existing active memory for this exact (account, customer, category, key)
  const { data: existing, error: fetchErr } = await supabase
    .from("customer_memories")
    .select("id, memory_value, provenance, confidence, expires_at")
    .eq("account_id", accountId)
    .eq("customer_id", customerId)
    .eq("category", category)
    .eq("memory_key", safeKey)
    .eq("status", "active")
    .maybeSingle();

  if (fetchErr) {
    return { success: false, error: fetchErr.message };
  }

  const nowIso = new Date().toISOString();

  if (existing) {
    const existingNorm = String(existing.memory_value || "").trim().toLowerCase();
    const nextNorm = safeValue.trim().toLowerCase();

    // Same value → refresh timestamp & strengthen confidence
    if (existingNorm === nextNorm) {
      const mergedProvenance =
        (PROVENANCE_RANK[provenance] || 1) > (PROVENANCE_RANK[existing.provenance] || 1)
          ? provenance
          : existing.provenance;
      const mergedConfidence = Math.max(Number(existing.confidence) || 0, clampedConfidence);

      const { data: updated, error: updErr } = await supabase
        .from("customer_memories")
        .update({
          provenance: mergedProvenance,
          confidence: mergedConfidence,
          source,
          expires_at: expiresAt ?? existing.expires_at,
          updated_at: nowIso,
        })
        .eq("id", existing.id)
        .eq("account_id", accountId)
        .select("*")
        .single();

      if (updErr) return { success: false, error: updErr.message };
      return { success: true, action: "refreshed", memory: updated };
    }

    // Conflicting value → enforce provenance hierarchy
    const existingRank = PROVENANCE_RANK[existing.provenance] || 1;
    const incomingRank = PROVENANCE_RANK[provenance] || 1;

    if (incomingRank < existingRank) {
      return {
        success: true,
        action: "preserved_higher_provenance",
        conflictResolution: `Preserved ${existing.provenance} memory over ${provenance}`,
        memory: existing,
      };
    }

    // Supersede older conflicting memory
    await supabase
      .from("customer_memories")
      .update({ status: "superseded", updated_at: nowIso })
      .eq("id", existing.id)
      .eq("account_id", accountId);
  }

  const memoryType = CATEGORY_TO_MEMORY_TYPE[category] || "long_term";
  const baseInsert = {
    account_id: accountId,
    customer_id: customerId,
    category,
    memory_key: safeKey,
    memory_value: safeValue,
    provenance,
    confidence: clampedConfidence,
    source,
    status: "active",
    expires_at: expiresAt,
    updated_at: nowIso,
  };

  // Attempt rich insert (with migration 085 columns); gracefully fall back if 085 not yet applied
  let created = null;
  let insErr = null;
  const richInsert = {
    ...baseInsert,
    memory_type: memoryType,
    ...(sourceMessageId ? { source_message_id: sourceMessageId } : {}),
    ...(metadata && typeof metadata === "object" ? { metadata } : {}),
  };

  const richRes = await supabase.from("customer_memories").insert(richInsert).select("*").single();
  if (richRes.error && /column .* does not exist|schema cache/i.test(richRes.error.message || "")) {
    const legacyRes = await supabase.from("customer_memories").insert(baseInsert).select("*").single();
    created = legacyRes.data;
    insErr = legacyRes.error;
  } else {
    created = richRes.data;
    insErr = richRes.error;
  }

  if (insErr) return { success: false, error: insErr.message };

  // Best-effort semantic embedding write (non-blocking; only when an embedding API key is configured)
  if (created?.id && (process.env.OPENAI_API_KEY || process.env.OPENROUTER_API_KEY)) {
    generateEmbedding(`${category} ${safeKey}: ${safeValue}`)
      .then((vec) => {
        if (!vec) return;
        return supabase
          .from("customer_memories")
          .update({ embedding: vec })
          .eq("id", created.id)
          .eq("account_id", accountId);
      })
      .catch(() => {});
  }

  return {
    success: true,
    action: existing ? "superseded_and_created" : "created",
    memory: created,
  };
}

/**
 * Retrieve ONLY the active, non-expired customer memories relevant to the active agent.
 * Strictly tenant- and customer-scoped.
 */
export async function retrieveRelevantCustomerMemories({
  accountId,
  customerId,
  agent = "sales",
  limit = 8,
}) {
  if (!accountId || !customerId) return [];

  try {
    const allowedCategories = AGENT_MEMORY_CATEGORIES[agent] || AGENT_MEMORY_CATEGORIES.sales;
    const nowIso = new Date().toISOString();

    const { data, error } = await getSupabase()
      .from("customer_memories")
      .select("id, category, memory_key, memory_value, provenance, confidence, source, expires_at, updated_at")
      .eq("account_id", accountId)
      .eq("customer_id", customerId)
      .eq("status", "active")
      .in("category", allowedCategories)
      .or(`expires_at.is.null,expires_at.gt.${nowIso}`)
      .order("confidence", { ascending: false })
      .limit(limit);

    if (error || !Array.isArray(data)) return [];
    return data;
  } catch {
    return [];
  }
}

/**
 * Soft-delete a customer memory (strictly tenant-scoped).
 */
export async function deleteCustomerMemory({ accountId, memoryId }) {
  if (!accountId || !memoryId) {
    return { success: false, error: "accountId and memoryId are required" };
  }

  const { error } = await getSupabase()
    .from("customer_memories")
    .update({ status: "deleted", updated_at: new Date().toISOString() })
    .eq("id", memoryId)
    .eq("account_id", accountId);

  if (error) return { success: false, error: error.message };
  return { success: true };
}

/**
 * Purge all customer intelligence & memories for a specific customer (GDPR / data-deletion request).
 * Strictly tenant- and customer-scoped.
 */
export async function purgeCustomerIntelligence({ accountId, customerId }) {
  if (!accountId || !customerId) {
    return { success: false, error: "accountId and customerId are required", purged: 0 };
  }

  const supabase = getSupabase();
  const nowIso = new Date().toISOString();

  const { data: deletedRows, error: memErr } = await supabase
    .from("customer_memories")
    .update({ status: "deleted", updated_at: nowIso })
    .eq("account_id", accountId)
    .eq("customer_id", customerId)
    .eq("status", "active")
    .select("id");

  if (memErr) {
    return { success: false, error: memErr.message, purged: 0 };
  }

  // Reset customer-level AI intent & summary fields (graceful if migration 085 not yet applied)
  try {
    await supabase
      .from("customers")
      .update({
        purchase_intent_score: 0,
        purchase_intent_level: "none",
        purchase_intent_signals: [],
        ai_profile_summary: null,
        intelligence_updated_at: nowIso,
      })
      .eq("id", customerId)
      .eq("account_id", accountId);
  } catch {
    // Non-blocking fallback
  }

  return {
    success: true,
    purged: deletedRows?.length || 0,
  };
}

/**
 * Purge expired memories for a merchant (retention enforcement).
 */
export async function purgeExpiredMemories(accountId) {
  if (!accountId) return { success: false, purged: 0 };
  const nowIso = new Date().toISOString();
  const { data, error } = await getSupabase()
    .from("customer_memories")
    .update({ status: "deleted", updated_at: nowIso })
    .eq("account_id", accountId)
    .eq("status", "active")
    .lte("expires_at", nowIso)
    .select("id");

  if (error) return { success: false, purged: 0, error: error.message };
  return { success: true, purged: data?.length || 0 };
}

/**
 * Format retrieved structured memories for Shared Business Context prompt injection.
 * Explicitly distinguishes `explicit`, `observed`, and `inferred` provenance.
 */
export function formatMemoriesForPrompt(memories = []) {
  if (!Array.isArray(memories) || memories.length === 0) return "";

  let block = `\n\n═══ PERSISTENT CUSTOMER INTELLIGENCE (${memories.length} verified memories) ═══\n`;
  block += `CRITICAL: Respect provenance labels. NEVER state an [inferred] preference as something the customer explicitly told you; use it gently to tailor suggestions.\n`;
  for (const m of memories) {
    const safeVal = sanitizeUntrustedData(m.memory_value, 180);
    block += `• [${m.provenance}] ${m.category} (${m.memory_key}): ${safeVal} (confidence: ${Math.round((Number(m.confidence) || 0.8) * 100)}%)\n`;
  }
  return block;
}
