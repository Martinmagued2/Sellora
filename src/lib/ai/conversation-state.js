/**
 * Persistent Conversation & Sales-Flow State Machine
 *
 * Reuses existing `conversations` (tags / metadata / status / ai_paused) and
 * `orders` tables — zero parallel state tables required.
 *
 * Ensures Sellora AI ALWAYS knows where a conversation left off across:
 *  - Multiple turns & interruptions
 *  - Comment -> Private DM handoffs
 *  - Order collection, confirmation, payment proof submission & verification
 *  - Human escalation & takeover
 */

export const CONVERSATION_STATES = [
  "new_inquiry",
  "product_identified",
  "product_info_requested",
  "price_provided",
  "dm_requested",
  "dm_sent",
  "customer_interested",
  "order_info_collection",
  "awaiting_confirmation",
  "awaiting_payment",
  "payment_proof_submitted",
  "payment_verification",
  "human_approval_required",
  "order_confirmed",
  "order_cancelled",
  "escalated_to_human",
];

const STATE_TAG_PREFIX = "state:";

/**
 * Parse structured conversation state from a `conversations` row and recent history.
 * Works gracefully even if `conversations.metadata` is null or absent.
 */
export function extractConversationState(conversation = null, recentMessages = [], recentOrders = []) {
  const tags = Array.isArray(conversation?.tags) ? conversation.tags : [];
  const meta =
    conversation?.metadata && typeof conversation.metadata === "object"
      ? conversation.metadata
      : {};
  const saved = meta.sales_state && typeof meta.sales_state === "object" ? meta.sales_state : {};

  // Check explicit state tag as fallback
  const stateTag = tags.find((t) => typeof t === "string" && t.startsWith(STATE_TAG_PREFIX));
  let stage = saved.stage || (stateTag ? stateTag.slice(STATE_TAG_PREFIX.length) : "new_inquiry");

  if (!CONVERSATION_STATES.includes(stage)) {
    stage = "new_inquiry";
  }

  // Authoritative overrides from conversation flags & latest order
  if (conversation?.ai_paused || conversation?.status === "escalated" || conversation?.status === "needs_attention") {
    stage = "escalated_to_human";
  } else if (Array.isArray(recentOrders) && recentOrders.length > 0) {
    const latest = recentOrders[0];
    const oStatus = String(latest.status || "").toLowerCase();
    const pStatus = String(latest.payment_status || "").toLowerCase();
    if (pStatus === "pending_verification") {
      stage = "payment_verification";
    } else if (oStatus === "pending" && ["instapay", "vodafone_cash", "wallet", "bank_transfer"].includes(String(latest.payment_method || "").toLowerCase()) && pStatus !== "paid") {
      stage = "awaiting_payment";
    } else if (oStatus === "confirmed" && stage === "awaiting_confirmation") {
      stage = "order_confirmed";
    } else if (oStatus === "cancelled" && stage === "order_confirmed") {
      stage = "order_cancelled";
    }
  }

  // Infer quoted price / discussed products from recent messages if not explicitly saved
  const discussedProducts = Array.isArray(saved.discussed_products) ? [...saved.discussed_products] : [];
  const quotedPrices = saved.quoted_prices && typeof saved.quoted_prices === "object" ? { ...saved.quoted_prices } : {};
  const dmSent = Boolean(saved.dm_sent || tags.includes("comment_dm_sent"));
  const collected = saved.collected_fields && typeof saved.collected_fields === "object" ? { ...saved.collected_fields } : {};

  // Extract phone / address already shared in recent incoming messages so AI NEVER asks twice
  for (const msg of recentMessages || []) {
    if (msg.direction !== "incoming" && msg.role !== "user") continue;
    const text = String(msg.content || "");
    if (!collected.phone) {
      const phoneMatch = text.match(/(?:\+?2?01[0125]\d{8}|\+?\d[\d\s-]{9,13}\d)/);
      if (phoneMatch) collected.phone = phoneMatch[0].replace(/\s+/g, "");
    }
    if (!collected.address) {
      const addrMatch = text.match(/(?:address\s*(?:is|:)?|عنوان[ي]?|العنوان)\s*[:\-]?\s*([^\n]{8,140})/i);
      if (addrMatch) collected.address = addrMatch[1].trim();
    }
  }

  return {
    stage,
    discussed_products: discussedProducts.slice(-5),
    quoted_prices: quotedPrices,
    dm_sent: dmSent,
    collected_fields: collected,
    preferred_language: saved.preferred_language || null,
    active_order_id: saved.active_order_id || null,
    updated_at: saved.updated_at || null,
  };
}

/**
 * Determine the next logical state after an AI turn based on customer message,
 * AI reply, executed tool results, and escalation status.
 */
export function computeNextConversationState({
  currentState = {},
  customerMessage = "",
  aiReply = "",
  toolResults = [],
  escalated = false,
  language = null,
  catalogProducts = [],
}) {
  const next = {
    stage: currentState.stage || "new_inquiry",
    discussed_products: Array.isArray(currentState.discussed_products) ? [...currentState.discussed_products] : [],
    quoted_prices: currentState.quoted_prices ? { ...currentState.quoted_prices } : {},
    dm_sent: Boolean(currentState.dm_sent),
    collected_fields: currentState.collected_fields ? { ...currentState.collected_fields } : {},
    preferred_language: language || currentState.preferred_language || null,
    active_order_id: currentState.active_order_id || null,
    updated_at: new Date().toISOString(),
  };

  const combinedText = `${customerMessage}\n${aiReply}`.toLowerCase();

  // Track discussed products & quoted prices from real catalog
  for (const p of (catalogProducts || []).slice(0, 40)) {
    const pName = String(p?.name || "").trim();
    if (pName.length >= 3 && combinedText.includes(pName.toLowerCase())) {
      if (!next.discussed_products.includes(pName)) {
        next.discussed_products.push(pName);
      }
      if (p.price !== undefined && p.price !== null) {
        next.quoted_prices[pName] = p.price;
      }
    }
  }
  next.discussed_products = next.discussed_products.slice(-5);

  if (escalated) {
    next.stage = "escalated_to_human";
    return next;
  }

  // Check tool results first (most authoritative signal)
  const createdOrder = (toolResults || []).find(
    (r) => (r?.toolName === "create_order" || r?.toolName === "checkout_cart") && r?.result?.success
  );
  if (createdOrder) {
    next.active_order_id = createdOrder.result.order_id || createdOrder.result.orderId || next.active_order_id;
    const pm = String(createdOrder.result.payment_method || "cod").toLowerCase();
    if (["instapay", "vodafone_cash", "wallet", "bank_transfer"].includes(pm)) {
      next.stage = "awaiting_payment";
    } else {
      next.stage = createdOrder.result.status === "confirmed" ? "order_confirmed" : "awaiting_confirmation";
    }
    return next;
  }

  const cartCalc = (toolResults || []).find((r) => r?.toolName === "calculate_cart_total" && r?.result?.success);
  if (cartCalc) {
    next.stage = "awaiting_confirmation";
    return next;
  }

  // Conversational progression cues (EN + AR + Franco)
  const custLower = String(customerMessage || "").toLowerCase();
  const replyLower = String(aiReply || "").toLowerCase();

  const buyingIntent =
    /\b(want\s+(one|this|it|to\s+order|to\s+buy)|i'?ll\s+take|order\s+this|place\s+an?\s+order|confirm|checkout)\b|(عايز\s+واحد|عايزة\s+واحد|هاخد|أطلب|اطلب|احجز|تأكيد\s+الطلب)|\b(3ayz|3ayza|a7gez|a3mel\s+order|ha5od|hakhod|tab\s+momken\s+a7gez)\b/i.test(
      custLower
    );

  const askingForDetails =
    /\b(address|phone\s+number|full\s+name|delivery\s+address|payment\s+method)\b|(العنوان|رقم\s+(التليفون|الموبايل)|الاسم\s+بالكامل|طريقة\s+الدفع)|\b(el\s+3enwan|ra2am|el\s+esm)\b/i.test(
      replyLower
    );

  const askingToConfirm =
    /\b(confirm\s+(your\s+)?order|shall\s+i\s+place|ready\s+to\s+confirm|order\s+summary)\b|(تأكيد\s+الطلب|نأكد\s+الطلب|ملخص\s+الطلب)/i.test(
      replyLower
    );

  const providedPrice =
    /\b\d[\d,.]*\s*(egp|usd|sar|aed|le)\b|(جنيه|ج\.م)/i.test(replyLower);

  if (askingToConfirm) {
    next.stage = "awaiting_confirmation";
  } else if (askingForDetails || (buyingIntent && next.discussed_products.length > 0)) {
    next.stage = "order_info_collection";
  } else if (buyingIntent) {
    next.stage = "customer_interested";
  } else if (providedPrice && next.discussed_products.length > 0) {
    next.stage = "price_provided";
  } else if (next.discussed_products.length > 0 && next.stage === "new_inquiry") {
    next.stage = "product_identified";
  }

  return next;
}

/**
 * Format conversation state into a concise, actionable prompt section so the AI
 * picks up seamlessly where it left off without repeating quoted prices or steps.
 */
export function formatConversationStateForPrompt(state) {
  if (!state) return "";
  const lines = [`\n\n═══ CURRENT CONVERSATION STATE (PERSISTENT — DO NOT RESTART FLOW) ═══`];
  lines.push(`Current Stage: ${state.stage}`);
  if (state.preferred_language) {
    lines.push(`Customer Preferred Language: ${state.preferred_language}`);
  }
  if (state.dm_sent) {
    lines.push(`Private DM Status: ALREADY SENT (continue from the DM — do NOT repeat the initial comment DM).`);
  }
  if (state.discussed_products?.length > 0) {
    const prodSummary = state.discussed_products
      .map((name) =>
        state.quoted_prices?.[name] !== undefined
          ? `${name} (already quoted at ${state.quoted_prices[name]})`
          : name
      )
      .join(", ");
    lines.push(`Previously Discussed Products: ${prodSummary}`);
  }
  const cf = state.collected_fields || {};
  const knownFields = Object.entries(cf)
    .filter(([, v]) => v)
    .map(([k, v]) => `${k}: ${v}`);
  if (knownFields.length > 0) {
    lines.push(`Already Collected Customer Details (DO NOT ask again): ${knownFields.join(" | ")}`);
  }
  if (state.active_order_id) {
    lines.push(`Active Order ID in this conversation: ${state.active_order_id}`);
  }
  lines.push(
    `Continuity Rule: Continue directly from stage "${state.stage}". If the customer already got a price or DM and says they want to buy, move immediately to collecting ONLY missing order details — never repeat the price pitch or restart from scratch.`
  );
  return lines.join("\n");
}

/**
 * Persist updated conversation state cleanly onto `conversations` (best-effort;
 * safely updates tags and metadata without failing if metadata column is absent).
 */
export async function persistConversationState(supabase, accountId, conversationId, nextState) {
  if (!supabase || !accountId || !conversationId || !nextState?.stage) return false;
  try {
    const { data: conv } = await supabase
      .from("conversations")
      .select("id, tags, metadata")
      .eq("id", conversationId)
      .eq("account_id", accountId)
      .maybeSingle();

    if (!conv) return false;

    const cleanTags = (Array.isArray(conv.tags) ? conv.tags : []).filter(
      (t) => !(typeof t === "string" && t.startsWith(STATE_TAG_PREFIX))
    );
    cleanTags.push(`${STATE_TAG_PREFIX}${nextState.stage}`);
    if (nextState.dm_sent && !cleanTags.includes("comment_dm_sent")) {
      cleanTags.push("comment_dm_sent");
    }

    const mergedMeta = {
      ...(conv.metadata && typeof conv.metadata === "object" ? conv.metadata : {}),
      sales_state: nextState,
    };

    const { error } = await supabase
      .from("conversations")
      .update({ tags: cleanTags, metadata: mergedMeta })
      .eq("id", conversationId)
      .eq("account_id", accountId);

    if (error) {
      // Fallback if `metadata` column doesn't exist in older schema
      await supabase
        .from("conversations")
        .update({ tags: cleanTags })
        .eq("id", conversationId)
        .eq("account_id", accountId);
    }
    return true;
  } catch (err) {
    console.warn("[CONV-STATE] Failed to persist state:", err?.message);
    return false;
  }
}
