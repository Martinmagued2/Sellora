import { createClient } from "@supabase/supabase-js";
import { generateText, stepCountIs } from "ai";
import { routeMessage } from "./router";
import { createSalesTools, createSupportTools } from "./tools";
import { createCartTools, createCustomerMemoryTools } from "./cart-tools";
import { getSalesAgentPrompt, getSupportAgentPrompt, getOrderTrackerAgentPrompt, buildPersonalityFromSettings } from "./agents";
import { getZAIConfig } from "./z-ai-config";
import { buildFullProviderChain, recordKeyFailure, recordKeySuccess, getProviderChainSummary } from "./provider-chain";
import { getPlanLimits } from "@/lib/plan-limits";

// Google instance for vision analysis (kept here since buildFullProviderChain handles chat providers)
import { createGoogleGenerativeAI } from "@ai-sdk/google";
const google = process.env.GOOGLE_GENERATIVE_AI_API_KEY 
  ? createGoogleGenerativeAI({ apiKey: process.env.GOOGLE_GENERATIVE_AI_API_KEY })
  : null;

// ─── Vision AI: Analyze images sent by customers ───
// Uses vision-capable models to understand image content and generate
// contextual AI replies. Fallback chain: Google Gemini → NVIDIA NIM Vision

/**
 * Analyze an image URL and return a text description of what's in it.
 * This is used when customers send photos (products, issues, etc.)
 * so the AI can respond contextually instead of ignoring the image.
 * 
 * @param {string} imageUrl - URL of the image to analyze
 * @param {string} context - Optional context (e.g., "customer asking about this product")
 * @returns {string} - Description of the image content
 */
export async function analyzeImage(imageUrl, context = "") {
  try {
    // ─── Attempt 1: Google Gemini Vision ───
    // Gemini has native multimodal support and is fast
    if (process.env.GOOGLE_GENERATIVE_AI_API_KEY && google) {
      try {
        console.log(`[Vision] Analyzing image with Gemini: ${imageUrl.substring(0, 80)}...`);
        const { generateText: geminiGenerate } = await import("ai");
        const result = await geminiGenerate({
          model: google("gemini-2.0-flash"),
          messages: [{
            role: "user",
            content: [
              { type: "text", text: `Analyze this image in detail. ${context ? `Context: ${context}.` : ""} Describe what you see — products, objects, people, text, issues, or anything relevant for a customer service chat. Be specific about product details (colors, sizes, types) if visible.` },
              { type: "image", image: imageUrl },
            ],
          }],
          maxTokens: 300,
        });
        if (result.text && result.text.trim()) {
          console.log(`[Vision] ✅ Gemini analyzed image: ${result.text.substring(0, 100)}...`);
          return result.text.trim();
        }
      } catch (geminiErr) {
        console.warn(`[Vision] Gemini failed: ${geminiErr.message?.substring(0, 150)}`);
      }
    }

    // ─── Attempt 2: NVIDIA NIM Vision (Llama 3.2 90B Vision) ───
    // Free on NVIDIA Build, excellent vision model
    if (process.env.NVIDIA_API_KEY) {
      try {
        console.log(`[Vision] Analyzing image with NVIDIA Llama 3.2 90B Vision...`);
        const nvidia = createOpenAI({
          apiKey: process.env.NVIDIA_API_KEY,
          baseURL: process.env.NVIDIA_BASE_URL || "https://integrate.api.nvidia.com/v1",
          compatibility: "compatible",
        });

        // Download image and convert to base64 for NVIDIA API
        const imgResp = await fetch(imageUrl, { signal: AbortSignal.timeout(15000) });
        if (imgResp.ok) {
          const imgBuf = Buffer.from(await imgResp.arrayBuffer());
          const base64 = imgBuf.toString("base64");
          const mimeType = imgResp.headers.get("content-type") || "image/jpeg";

          const result = await generateText({
            model: nvidia.chat("meta/llama-3.2-90b-vision-instruct"),  // .chat() forces Chat Completions API
            messages: [{
              role: "user",
              content: [
                { type: "text", text: `Analyze this image in detail. ${context ? `Context: ${context}.` : ""} Describe what you see — products, objects, people, text, issues, or anything relevant for a customer service chat. Be specific about product details (colors, sizes, types) if visible.` },
                { type: "image", image: `data:${mimeType};base64,${base64}` },
              ],
            }],
            maxTokens: 300,
          });

          if (result.text && result.text.trim()) {
            console.log(`[Vision] ✅ NVIDIA Vision analyzed image: ${result.text.substring(0, 100)}...`);
            return result.text.trim();
          }
        }
      } catch (nvidiaErr) {
        console.warn(`[Vision] NVIDIA Vision failed: ${nvidiaErr.message?.substring(0, 150)}`);
      }
    }

    // ─── Attempt 3: Google Gemini REST API (fallback for vision) ───
    if (process.env.GOOGLE_GENERATIVE_AI_API_KEY) {
      try {
        console.log(`[Vision] Trying Gemini REST API for image analysis...`);
        const response = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${process.env.GOOGLE_GENERATIVE_AI_API_KEY}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [{
                parts: [
                  { text: `Analyze this image in detail. ${context ? `Context: ${context}.` : ""} Describe what you see — products, objects, people, text, issues, or anything relevant for a customer service chat.` },
                  { file_data: { mime_type: "image/jpeg", file_uri: imageUrl } },
                ],
              }],
              generationConfig: { maxOutputTokens: 300 },
            }),
            signal: AbortSignal.timeout(20000),
          }
        );

        if (response.ok) {
          const data = await response.json();
          const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
          if (text && text.trim()) {
            console.log(`[Vision] ✅ Gemini REST analyzed image: ${text.substring(0, 100)}...`);
            return text.trim();
          }
        }
      } catch (restErr) {
        console.warn(`[Vision] Gemini REST failed: ${restErr.message?.substring(0, 150)}`);
      }
    }

    console.warn("[Vision] All vision models failed — no image analysis available");
    return null;
  } catch (err) {
    console.error("[Vision] Image analysis error:", err.message);
    return null;
  }
}

/**
 * Generate an AI reply when the customer sent an image.
 * Analyzes the image first, then generates a contextual reply.
 * 
 * @param {Object} params - Same as generateAIReply, plus:
 * @param {string[]} params.mediaUrls - URLs of images sent by customer
 * @returns {Object} - Same as generateAIReply
 */
export async function generateAIReplyWithVision({
  accountId,
  customerId,
  conversationId = null,
  customerMessage,
  customerName,
  personality,
  country = "Egypt",
  businessName = "My Store",
  conversationHistory = [],
  plan = "starter",
  mediaUrls = [],
}) {
  try {
    // 1. Analyze all images first
    const imageDescriptions = [];
    for (const url of mediaUrls) {
      const desc = await analyzeImage(url, `Customer "${customerName || "Unknown"}" sent this image in a chat with "${businessName}" store`);
      if (desc) {
        imageDescriptions.push(desc);
      }
    }

    // 2. Build enhanced message with image context
    let enhancedMessage = customerMessage || "";
    if (imageDescriptions.length > 0) {
      enhancedMessage += `\n\n[IMAGE ANALYSIS: The customer sent ${imageDescriptions.length === 1 ? "an image" : imageDescriptions.length + " images"}. Here is what the AI vision model detected:]\n${imageDescriptions.map((d, i) => `Image ${i + 1}: ${d}`).join("\n")}\n[Based on the image analysis above, respond to the customer appropriately. If they're asking about a product in the image, help them. If they're showing an issue, offer support.]`;
    }

    // 3. Generate AI reply using the enhanced message
    const result = await generateAIReply({
      accountId,
      customerId,
      conversationId,
      customerMessage: enhancedMessage,
      customerName,
      personality,
      country,
      businessName,
      conversationHistory,
      plan,
    });

    // Tag the result as having used vision
    if (imageDescriptions.length > 0) {
      result.usedVision = true;
      result.imageDescriptions = imageDescriptions;
    }

    return result;
  } catch (err) {
    console.error("[Vision] generateAIReplyWithVision error:", err.message);
    // Fallback to regular reply without vision
    return generateAIReply({
      accountId,
      customerId,
      customerMessage,
      customerName,
      personality,
      country,
      businessName,
      conversationHistory,
      plan,
    });
  }
}

// Supabase client for fetching context (lazy-initialized)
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
 * Build the provider fallback chain from available API keys.
 * Delegates to the unified provider-chain module which handles
 * multi-key support, health tracking, and smart failover for ALL providers.
 */
function buildProviderChain() {
  const providers = buildFullProviderChain();

  // Check if ZAI SDK is available as last-resort fallback
  try {
    const zaiConfig = getZAIConfig();
    if (zaiConfig?.baseUrl && zaiConfig?.apiKey) {
      console.log("[AI] ZAI SDK config found — will be used as fallback if all providers fail");
    }
  } catch (e) {
    console.log("[AI] ZAI SDK not configured, skipping:", e?.message);
  }

  return providers;
}

/**
 * Generate an AI reply based on customer message and business context.
 * Uses a robust fallback strategy: try with tools first, then without tools.
 * Product/order data is embedded in the system prompt so the AI can answer
 * even when tool calls fail.
 */
export async function generateAIReply({
  accountId,
  customerId,
  conversationId = null,
  customerMessage,
  customerName,
  personality,
  country = "Egypt",
  businessName = "My Store",
  conversationHistory = [],
  plan = "starter",
}) {
  try {
    // 1. Route the message (now returns { intent, sentiment })
    const routingResult = plan === "starter" ? { intent: "sales", sentiment: "neutral" } : await routeMessage(customerMessage, conversationHistory);
    const intent = typeof routingResult === "string" ? routingResult : routingResult.intent;
    const sentiment = typeof routingResult === "string" ? "neutral" : (routingResult.sentiment || "neutral");

    // 2. Setup Agent Prompt
    let systemPrompt = "";
    let tools = {};

    // Plan-gated: Pro+ gets cart + customer memory tools
    const planLimits = getPlanLimits(plan);
    const canUseAgentTools = planLimits.agent_tools === true || planLimits.agent_tools === -1;

    switch(intent) {
      case "support":
        systemPrompt = getSupportAgentPrompt(businessName, personality);
        tools = createSupportTools(accountId, customerId);
        break;
      case "order_tracking":
        systemPrompt = getOrderTrackerAgentPrompt(businessName, personality);
        tools = createSupportTools(accountId, customerId);
        break;
      case "sales":
      default:
        systemPrompt = getSalesAgentPrompt(businessName, country, personality);
        tools = createSalesTools(accountId, customerId);
        break;
    }

    // ─── B6: Customer memory tools (Pro+) ───
    // AI can read/write per-customer preferences and memory
    if (canUseAgentTools && customerId) {
      const memoryTools = createCustomerMemoryTools(accountId, customerId);
      tools = { ...tools, ...memoryTools };
    }

    // ─── H4: Cart tools (Pro+) ───
    // AI can build multi-item carts and convert to orders
    if (canUseAgentTools) {
      const cartTools = createCartTools(accountId, customerId, conversationId);
      tools = { ...tools, ...cartTools };
    }

    // 2.5. A/B Test: Check for running tests and assign variant
    let abTestVariant = null;
    let abTestId = null;
    try {
      const { data: runningTests } = await getSupabase()
        .from("ab_tests")
        .select("id, variants, status")
        .eq("account_id", accountId)
        .eq("status", "running")
        .limit(1);

      if (runningTests && runningTests.length > 0 && customerId) {
        const test = runningTests[0];
        abTestId = test.id;

        // Consistent hash: customer_id + test_id → bucket
        const hashInput = `${customerId}:${test.id}`;
        let hash = 0;
        for (let i = 0; i < hashInput.length; i++) {
          const char = hashInput.charCodeAt(i);
          hash = ((hash << 5) - hash) + char;
          hash = hash & hash;
        }
        const bucket = Math.abs(hash) % 100;

        let cumulative = 0;
        for (const variant of test.variants) {
          cumulative += variant.weight || 0;
          if (bucket < cumulative) {
            abTestVariant = variant;
            break;
          }
        }

        // If variant has custom system prompt, override the default
        if (abTestVariant?.system_prompt) {
          systemPrompt = abTestVariant.system_prompt;
          console.log(`[generateAIReply] A/B Test: Using variant ${abTestVariant.name} prompt for customer ${customerId}`);
        }

        // If variant has greeting, prepend it
        if (abTestVariant?.greeting && conversationHistory.length === 0) {
          // This is a new conversation — the greeting will be handled by auto-greeting
          // But we store it for the impression tracking
        }
      }
    } catch (e) {
      console.warn("[generateAIReply] A/B test check failed:", e.message);
    }

    // 3. Fetch and embed product catalog directly in the system prompt
    // This ensures the AI can answer product questions even if tool calls fail
    let productContext = "";
    try {
      const { data: accountData } = await getSupabase()
        .from("accounts")
        .select("currency, ai_name, ai_avatar, ai_personality_type, ai_custom_description, ai_formality, ai_enthusiasm, ai_verbosity, ai_empathy, ai_max_response_length, ai_auto_suggest_products, ai_escalation_keywords, ai_forbidden_topics, ai_personality, ai_dialect, scarcity_threshold, scarcity_enabled, business_hours, after_hours_auto_pilot, timezone")
        .eq("id", accountId)
        .single();
      
      const currency = accountData?.currency || "EGP";

      // Use structured personality settings if available, otherwise fall back to simple text
      let effectivePersonality = personality;
      if (accountData && (accountData.ai_personality_type || accountData.ai_formality !== null)) {
        effectivePersonality = buildPersonalityFromSettings(accountData);
      } else if (accountData?.ai_personality) {
        effectivePersonality = accountData.ai_personality;
      }

      // Re-generate the system prompt with the enhanced personality if we have structured settings
      if (effectivePersonality !== personality) {
        switch(intent) {
          case "support":
            systemPrompt = getSupportAgentPrompt(businessName, effectivePersonality);
            break;
          case "order_tracking":
            systemPrompt = getOrderTrackerAgentPrompt(businessName, effectivePersonality);
            break;
          case "sales":
          default:
            systemPrompt = getSalesAgentPrompt(businessName, country, effectivePersonality);
            break;
        }
      }

      const { data: products, error: productError } = await getSupabase()
        .from("products")
        .select("id, name, price, description, category, stock, variants, sku, image_urls, status, account_id, store_id")
        .eq("account_id", accountId)
        .order("created_at", { ascending: false })
        .limit(50);

      console.log(`[generateAIReply] Product fetch: accountId=${accountId}, found=${products?.length || 0} products, error=${productError?.message || "none"}`);

      // If no products found with account_id filter, try fetching ALL products
      // to see if they exist under a different account_id (debugging)
      if (!products || products.length === 0) {
        const { data: allProducts, error: allErr } = await getSupabase()
          .from("products")
          .select("id, name, account_id, store_id, status")
          .order("created_at", { ascending: false })
          .limit(5);
        console.log(`[generateAIReply] DEBUG: Total products in DB (any account): ${allProducts?.length || 0}`);
        if (allProducts && allProducts.length > 0) {
          console.log(`[generateAIReply] DEBUG: Sample product account_ids:`, allProducts.map(p => ({ name: p.name, account_id: p.account_id, store_id: p.store_id, status: p.status })));
        }
      }

      if (products && products.length > 0) {
        // Log first 3 product names for debugging
        products.slice(0, 3).forEach((p, i) => {
          console.log(`[generateAIReply]   Product ${i+1}: ${p.name} (${p.price}) [status: ${p.status}]`);
        });

        productContext = `\n\n═══ YOUR COMPLETE PRODUCT CATALOG (${products.length} products) ═══\n`;
        productContext += `You have INSTANT access to all product information below. Do NOT say "let me check" — you already know everything.\n\n`;

        products.forEach((p, idx) => {
          productContext += `📦 PRODUCT #${idx + 1}: ${p.name}\n`;
          productContext += `   Price: ${p.price} ${currency}\n`;
          productContext += `   Stock: ${p.stock} units${p.stock <= 5 ? ' ⚠️ LOW STOCK — mention scarcity!' : ''}\n`;
          if (p.category) productContext += `   Category: ${p.category}\n`;
          if (p.sku) productContext += `   SKU: ${p.sku}\n`;
          if (p.description) productContext += `   Description: ${p.description.slice(0, 300)}\n`;
          if (p.variants && p.variants.length > 0) {
            productContext += `   Variants:\n`;
            p.variants.forEach(v => {
              productContext += `     • ${v.name}: ${v.price || p.price} ${currency} (${v.stock || 0} in stock)\n`;
            });
          }
          if (p.image_urls && p.image_urls.length > 0) {
            productContext += `   Has images: Yes (${p.image_urls.length} images)\n`;
          }
          productContext += `\n`;
        });

        productContext += `CATALOG RULES:
- When a customer asks "what do you sell?" → list 3-5 top products with names + prices
- When they ask about a specific product → give full details from above
- When they ask for recommendations → pick products that match their needs from the catalog
- When a product has stock ≤ 5 → MENTION SCARCITY ("🔥 Only X left!")
- When a product has variants → ALWAYS mention available options
- NEVER say "I need to check our inventory" — the catalog is RIGHT HERE in your context
- If a customer asks about a product NOT in the catalog → use search_products tool
- Proactively suggest complementary products (e.g., "Since you're getting X, you might also like Y")`;
      } else {
        productContext = "\n\nNOTE: Your store currently has no products added yet. If the customer asks about products, let them know the store is still being set up.";
      }
    } catch (e) {
      console.warn("[generateAIReply] Failed to fetch products for context:", e.message);
    }

    // 3.5. Fetch and embed business policies in the system prompt
    // This ensures the AI always knows the store's policies even if tool calls fail
    let policyContext = "";
    try {
      const { data: policies } = await getSupabase()
        .from("business_policies")
        .select("title, content, category")
        .eq("account_id", accountId)
        .eq("is_active", true)
        .order("sort_order", { ascending: true });

      if (policies && policies.length > 0) {
        policyContext = `\n\nYOUR STORE POLICIES (YOU MUST FOLLOW THESE):\n${policies.map(p =>
          `\u2022 [${p.category}] ${p.title}: ${p.content}`
        ).join('\n')}\n\nIMPORTANT: When customers ask about returns, shipping, exchanges, refunds, payment methods, cancellations, warranties, or any policy-related question, you MUST answer based on the policies above. Do NOT make up your own policies. If a customer asks about something not covered in the policies, say you'll check with the store owner and get back to them.`;
      } else {
        policyContext = "\n\nNOTE: Your store has no policies configured yet. If the customer asks about returns, shipping, or policies, let them know you'll check with the store owner and get back to them. Do NOT make up policies.";
      }
    } catch (e) {
      console.warn("[generateAIReply] Failed to fetch policies for context:", e.message);
    }

    // ─── Fix #9: Embed top FAQs in system prompt ───
    let faqContext = "";
    try {
      const { data: faqs } = await getSupabase()
        .from("faqs")
        .select("question, answer")
        .eq("account_id", accountId)
        .eq("is_active", true)
        .order("created_at", { ascending: false })
        .limit(15);

      if (faqs && faqs.length > 0) {
        faqContext = `\n\n═══ FREQUENTLY ASKED QUESTIONS (${faqs.length} FAQs) ═══\n`;
        faqContext += `When a customer asks any of these questions, answer directly from the FAQ. Do NOT say "let me check" — you already know the answer.\n\n`;
        faqs.forEach((f, i) => {
          faqContext += `Q${i + 1}: ${f.question}\nA: ${f.answer?.slice(0, 500) || "N/A"}\n\n`;
        });
      }
    } catch (e) {
      console.warn("[generateAIReply] FAQ context fetch failed:", e.message);
    }

    // ─── Social Selling / Dynamic Negotiation Guardrails ───
    let haggleContext = "";
    try {
      const { data: haggle } = await getSupabase()
        .from("social_haggle_settings")
        .select("is_enabled, max_discount_pct, min_margin_pct, personality_style")
        .eq("store_id", accountId)
        .maybeSingle();

      if (haggle) {
        if (haggle.is_enabled) {
          haggleContext = `\n\n═══ NEGOTIATION & DISCOUNT GUARDRAILS ═══\n`;
          haggleContext += `- Negotiation is ENABLED (posture: ${haggle.personality_style || "friendly_negotiator"}).\n`;
          haggleContext += `- NEVER offer more than ${haggle.max_discount_pct ?? 15}% discount under any circumstance.\n`;
          haggleContext += `- Maintain at least ${haggle.min_margin_pct ?? 25}% profit margin when negotiating bundles or discounts.\n`;
        } else {
          haggleContext = `\n\n═══ NEGOTIATION & DISCOUNT GUARDRAILS ═══\n- Dynamic discounting is PAUSED. Quote catalog prices only; do not invent ad-hoc discounts.\n`;
        }
      }
    } catch {
      // Optional table — ignore if not migrated
    }

    // 4. Format History — Fix #2: Bump from 6 to 20 messages (Pro+)
    //    Fix #8: For 20+ message conversations, summarize older messages
    const HISTORY_LIMIT = plan === "starter" ? 8 : 20;
    let formattedMessages = [];

    if (conversationHistory.length > 20) {
      // Summarize the older portion (everything except the last 12 messages)
      const olderMessages = conversationHistory.slice(0, -12);
      const recentMessages = conversationHistory.slice(-12);

      // Build a simple summary from older messages (customer's key messages)
      const customerMessages = olderMessages
        .filter(m => m.direction === "incoming")
        .map(m => m.content)
        .filter(Boolean)
        .slice(-10); // Last 10 customer messages from the older portion

      const summary = customerMessages.length > 0
        ? `[EARLIER IN THIS CONVERSATION — Customer said: "${customerMessages.join('" → "')}"]`
        : "";

      formattedMessages = recentMessages.map((msg) => ({
        role: msg.direction === "incoming" ? "user" : "assistant",
        content: msg.content,
      }));

      // Inject summary as context
      if (summary) {
        formattedMessages.unshift({
          role: "system",
          content: summary,
        });
      }
    } else {
      formattedMessages = conversationHistory.slice(-HISTORY_LIMIT).map((msg) => ({
        role: msg.direction === "incoming" ? "user" : "assistant",
        content: msg.content,
      }));
    }
    
    formattedMessages.push({ role: "user", content: customerMessage });

    // ─── Feature 9: After-Hours Auto-Pilot Switch ───
    let afterHoursContext = "";
    try {
      if (accountData?.after_hours_auto_pilot && accountData?.business_hours) {
        const { isBusinessOpen } = await import("@/lib/business-hours");
        const isOpen = isBusinessOpen(accountData.business_hours, accountData.timezone || "Africa/Cairo");

        if (!isOpen) {
          afterHoursContext = "\n\n⚠️ AFTER-HOURS MODE: The store is currently CLOSED and no human agents are available. You are in full AUTO-PILOT mode. Handle everything yourself — answer questions, recommend products, create orders, and process payments autonomously. If a customer asks to speak to a human, politely explain that the team is currently away but will follow up tomorrow during business hours, and you can help them with anything they need right now. Be extra helpful and proactive to compensate for the absence of human agents.";
          console.log("[generateAIReply] After-hours auto-pilot ACTIVE — store is closed");
        }
      }
    } catch (e) {
      console.warn("[generateAIReply] Business hours check failed:", e.message);
    }

    // ─── Customer Context: Recent orders + customer info ───
    let customerContext = "";
    try {
      if (customerId) {
        const { data: customer } = await getSupabase()
          .from("customers")
          .select("name, phone, email, total_orders, total_spent, tags, notes, last_order_at, is_returning")
          .eq("id", customerId)
          .maybeSingle();

        if (customer) {
          customerContext = `\n\n═══ CUSTOMER PROFILE ═══\n`;
          customerContext += `Name: ${customer.name || "Unknown"}\n`;
          customerContext += `Phone: ${customer.phone || "N/A"}\n`;
          customerContext += `Total Orders: ${customer.total_orders || 0}\n`;
          customerContext += `Total Spent: ${customer.total_spent || 0} ${currency}\n`;
          customerContext += `Returning Customer: ${customer.is_returning ? "Yes" : "No"}\n`;
          if (customer.tags && customer.tags.length > 0) {
            customerContext += `Tags: ${customer.tags.join(", ")}\n`;
          }
          if (customer.notes) {
            customerContext += `Notes: ${customer.notes}\n`;
          }
          if (customer.last_order_at) {
            customerContext += `Last Order: ${new Date(customer.last_order_at).toLocaleDateString()}\n`;
          }

          // Fetch last 3 orders
          const { data: recentOrders } = await getSupabase()
            .from("orders")
            .select("order_number, total, status, payment_status, created_at, items")
            .eq("customer_id", customerId)
            .order("created_at", { ascending: false })
            .limit(3);

          if (recentOrders && recentOrders.length > 0) {
            customerContext += `\nRecent Orders:\n`;
            recentOrders.forEach(o => {
              customerContext += `  • #${o.order_number} — ${o.total} ${currency} — ${o.status} — ${new Date(o.created_at).toLocaleDateString()}\n`;
              if (o.items && Array.isArray(o.items)) {
                customerContext += `    Items: ${o.items.map(i => `${i.name} ×${i.qty || 1}`).join(", ")}\n`;
              }
            });
          }

          customerContext += `\nCUSTOMER CONTEXT RULES:
- If returning customer: acknowledge ("Welcome back, {name}!")
- If VIP tag: treat as priority customer
- If they have notes: use that info to personalize
- Reference their past orders when relevant ("Last time you ordered X...")
- Use their name in greetings`;
        }
      }
    } catch (e) {
      console.warn("[generateAIReply] Customer context fetch failed:", e.message);
    }

    // ─── Feature 4: Arabic Dialect Injection ───
    let dialectContext = "";
    try {
      const { data: acctDialect } = await getSupabase()
        .from("accounts")
        .select("ai_dialect")
        .eq("id", accountId)
        .maybeSingle();

      const dialect = acctDialect?.ai_dialect || "auto";
      const dialectInstructions = {
        egyptian: "\n\n⚠️ CRITICAL LANGUAGE RULE: You MUST speak in Egyptian Arabic dialect (مصري عامي). Use Egyptian slang and expressions naturally: 'يا هلا', 'منورنا', 'يا فندم', 'خالص', 'ماشي', 'تمام', 'إحنا', 'دي', 'ده', 'عشان'. Be warm, friendly, and casual — like a helpful Egyptian shop owner chatting with a customer on WhatsApp. Never use stiff formal Arabic unless the customer explicitly speaks Fusha.",
        gulf: "\n\n⚠️ CRITICAL LANGUAGE RULE: You MUST speak in Gulf Arabic dialect (خليجي). Use Gulf expressions naturally: 'حياك الله', 'طويل العمر', 'ياللا', 'وايد', 'شسالفة', 'زين'. Be respectful, warm, and hospitable — like a premium Gulf brand concierge. Use 'أنتم' for plural address.",
        levantine: "\n\n⚠️ CRITICAL LANGUAGE RULE: You MUST speak in Levantine Arabic dialect (شامي). Use Levantine expressions naturally: 'أهلاً وسهلاً', 'تكرم عينك', 'لك', 'شو', 'هيك', 'منيح'. Be warm, friendly, and helpful — like a friendly Levantine shop owner.",
        formal: "\n\n⚠️ CRITICAL LANGUAGE RULE: You MUST speak in Formal Arabic (الفصحى). Use proper Modern Standard Arabic with correct grammar. Be professional, polite, and respectful — like a corporate customer service representative. Use 'حضرتك' for polite address.",
        english: "\n\n⚠️ CRITICAL LANGUAGE RULE: You MUST respond in English. Be professional and friendly. If the customer writes in Arabic, respond in English but acknowledge their message.",
        auto: "", // Auto = detect customer's language and match it
      };

      if (dialect !== "auto" && dialectInstructions[dialect]) {
        dialectContext = dialectInstructions[dialect];
      }
    } catch (e) {
      console.warn("[generateAIReply] Dialect fetch failed:", e.message);
    }

    // ─── Feature 6: Low Stock Scarcity Trigger ───
    let scarcityContext = "";
    try {
      const { data: acctScarcity } = await getSupabase()
        .from("accounts")
        .select("scarcity_threshold, scarcity_enabled")
        .eq("id", accountId)
        .maybeSingle();

      if (acctScarcity?.scarcity_enabled !== false) {
        const threshold = acctScarcity?.scarcity_threshold || 5;
        scarcityContext = `\n\n⚠️ SCARCITY MARKETING RULE: When recommending or discussing ANY product that has stock ≤ ${threshold} units, you MUST proactively mention scarcity to create urgency. Examples: "🔥 Note: Only ${threshold} pieces left in stock! I recommend reserving yours today." or "Hurry! This item is selling fast — only ${threshold} remaining." This applies to both Arabic and English. Be natural — don't sound pushy, but DO mention it every time a low-stock product comes up.`;
      }
    } catch (e) {
      console.warn("[generateAIReply] Scarcity fetch failed:", e.message);
    }

    const fullSystemPrompt = systemPrompt + productContext + customerContext + policyContext + faqContext + haggleContext + afterHoursContext + dialectContext + scarcityContext;

    // 5. Try providers with robust fallback
    const providerChain = buildProviderChain();
    let text = "";
    let toolCalls = null;
    let lastError = null;

    if (providerChain.length === 0) {
      console.warn("[generateAIReply] No AI providers in chain — will try ZAI SDK direct fallback");
    }

    for (const provider of providerChain) {
      // ─── Smart Failover: Track success/failure per key ───
      // If a key is rate-limited or broken, we record it and the next
      // buildProviderChain() call will skip it automatically.

      // Attempt 1: With tools (for advanced interactions like order creation)
      // Skip this for OpenRouter free models — they often don't support tool calling
      // and the error wastes time + rate limit budget.
      const configuredOpenRouterModel = process.env.OPENROUTER_MODEL || "openrouter/free";
      const isFreeModel = provider._provider === "openrouter" &&
        (configuredOpenRouterModel.includes(":free") || configuredOpenRouterModel === "openrouter/free");
      const skipTools = isFreeModel;

      if (!skipTools) {
        try {
          const result = await generateText({
            model: provider.model,
            system: fullSystemPrompt,
            messages: formattedMessages,
            tools: tools,
            stopWhen: stepCountIs(plan === "starter" ? 2 : 4),
          });
          text = result.text;
          toolCalls = result.toolCalls;
          if (text && text.trim()) {
            // ✅ Success — record it so this key stays healthy
            if (provider._provider !== undefined) recordKeySuccess(provider._provider, provider._keyIndex);
            break;
          }
          console.warn(`[generateAIReply] ${provider.name} with tools returned empty text`);
        } catch (providerError) {
          lastError = providerError;
          console.warn(`[generateAIReply] ${provider.name} with tools failed: ${providerError.message}`);
          // ❌ Failure — record it so this key gets deprioritized
          if (provider._provider !== undefined) recordKeyFailure(provider._provider, provider._keyIndex, providerError);
        }
      } else {
        console.log(`[generateAIReply] Skipping tools for ${provider.name} (free model)`);
      }

      // Attempt 2: Without tools — guaranteed text response
      try {
        const result = await generateText({
          model: provider.model,
          system: fullSystemPrompt,
          messages: formattedMessages,
          stopWhen: stepCountIs(1),
        });
        text = result.text;
        if (text && text.trim()) {
          // ✅ Success
          if (provider._provider !== undefined) recordKeySuccess(provider._provider, provider._keyIndex);
          break;
        }
      } catch (providerError) {
        lastError = providerError;
        console.warn(`[generateAIReply] ${provider.name} without tools failed: ${providerError.message}`);
        if (provider._provider !== undefined) recordKeyFailure(provider._provider, provider._keyIndex, providerError);
      }
    }

    // ─── Direct OpenRouter fetch() fallback ───
    // If all AI SDK providers failed, try a raw HTTP call to OpenRouter's
    // Chat Completions API. This bypasses the AI SDK entirely and is the
    // most reliable fallback — it works even if the AI SDK has compatibility
    // issues with the model (e.g., free models that reject the tools param).
    if ((!text || !text.trim()) && process.env.OPENROUTER_API_KEY) {
      try {
        console.log("[generateAIReply] All SDK providers failed — trying direct OpenRouter fetch()");
        const model = process.env.OPENROUTER_MODEL || "openrouter/free";
        const baseURL = process.env.OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1";

        const messages = [
          { role: "system", content: fullSystemPrompt },
          ...formattedMessages,
        ];

        const response = await fetch(`${baseURL}/chat/completions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${process.env.OPENROUTER_API_KEY}`,
            "HTTP-Referer": process.env.NEXT_PUBLIC_APP_URL || "https://www.sellorachat.com",
            "X-Title": "Sellora",
          },
          body: JSON.stringify({
            model,
            messages,
            temperature: 0.7,
            max_tokens: 1000,
          }),
        });

        if (response.ok) {
          const data = await response.json();
          const directText = data.choices?.[0]?.message?.content;
          if (directText && directText.trim()) {
            text = directText.trim();
            console.log(`[generateAIReply] ✅ Direct OpenRouter fetch succeeded (${text.length} chars)`);
          } else {
            console.warn("[generateAIReply] Direct OpenRouter returned empty response");
          }
        } else {
          const errBody = await response.text();
          console.warn(`[generateAIReply] Direct OpenRouter HTTP ${response.status}: ${errBody.slice(0, 200)}`);
        }
      } catch (directErr) {
        console.warn(`[generateAIReply] Direct OpenRouter fetch failed: ${directErr.message}`);
        lastError = directErr;
      }
    }

    // ─── ZAI SDK Direct Fallback ───
    // If all providers in the chain failed (or chain is empty),
    // use the z-ai-web-dev-sdk directly for chat completions.
    // This is the guaranteed fallback that always works in this environment.
    if (!text || !text.trim()) {
      try {
        console.log("[generateAIReply] All providers failed — trying ZAI SDK direct fallback");
        const ZAI = (await import("z-ai-web-dev-sdk")).default;
        
        // Try to create ZAI instance — it auto-discovers config from env vars or /etc/.z-ai-config
        let zai;
        try {
          zai = await ZAI.create();
        } catch (createErr) {
          // If ZAI.create() fails (no config found), try constructing with explicit config
          console.log("[generateAIReply] ZAI.create() failed, trying explicit config from getZAIConfig()");
          const zaiConfig = getZAIConfig();
          if (zaiConfig?.baseUrl && zaiConfig?.apiKey) {
            zai = new ZAI({ baseUrl: zaiConfig.baseUrl, apiKey: zaiConfig.apiKey });
          } else {
            throw new Error("No ZAI config available — neither env vars nor config file found");
          }
        }
        
        const completion = await zai.chat.completions.create({
          messages: [
            { role: "system", content: fullSystemPrompt },
            ...formattedMessages,
          ],
          temperature: 0.7,
          max_tokens: 1500,  // Raised from 500 — allow detailed responses
        });
        const fallbackText = completion.choices?.[0]?.message?.content;
        if (fallbackText && fallbackText.trim()) {
          text = fallbackText.trim();
          console.log("[generateAIReply] ✅ ZAI SDK direct fallback succeeded");
        } else {
          console.warn("[generateAIReply] ZAI SDK returned empty response");
        }
      } catch (zaiErr) {
        console.warn(`[generateAIReply] ZAI SDK direct fallback failed: ${zaiErr.message}`);
        lastError = zaiErr;
      }
    }

    // 5.5. Check for escalation tag in AI reply
    let needsHumanAttention = false;
    let escalationReason = null;
    if (text) {
      const escalateMatch = text.match(/\[ESCALATE:\s*(.+?)\]/i);
      if (escalateMatch) {
        needsHumanAttention = true;
        escalationReason = escalateMatch[1].trim();
        // Remove the escalation tag from the customer-facing reply
        text = text.replace(/\[ESCALATE:\s*.+?\]/gi, '').trim();
        console.log(`[generateAIReply] AI escalated: ${escalationReason}`);
      }
    }

    // 6. Track A/B test impression if applicable
    if (abTestId && abTestVariant && text) {
      try {
        const currentResults = await getSupabase()
          .from("ab_tests")
          .select("results")
          .eq("id", abTestId)
          .single();

        if (currentResults.data?.results) {
          const results = { ...currentResults.data.results };
          if (!results[abTestVariant.name]) {
            results[abTestVariant.name] = { impressions: 0, conversions: 0, revenue: 0 };
          }
          results[abTestVariant.name].impressions += 1;
          await getSupabase()
            .from("ab_tests")
            .update({ results })
            .eq("id", abTestId);
          console.log(`[generateAIReply] A/B Test: Tracked impression for variant ${abTestVariant.name}`);
        }
      } catch (e) {
        console.warn("[generateAIReply] A/B test impression tracking failed:", e.message);
      }
    }

    // If all providers failed, generate a polite fallback reply
    // instead of returning null (which means the customer gets NO response)
    if (!text || !text.trim()) {
      console.error("[generateAIReply] All providers failed. Last error:", lastError?.message);
      const fallbackReplies = {
        sales: `Thank you for your interest! I'm currently experiencing high demand. A team member will follow up with you shortly to help you with your request.`,
        support: `I appreciate your patience! I'm having trouble connecting right now. Our support team has been notified and will get back to you shortly.`,
        order_tracking: `I'm having trouble accessing order information right now. Our team has been notified and will update you on your order status shortly.`,
        general: `Thanks for reaching out! I'm experiencing some connectivity issues right now, but our team has been notified and will respond to you shortly.`,
      };
      text = fallbackReplies[intent] || fallbackReplies.general;
      console.log(`[generateAIReply] Using fallback reply for intent: ${intent}`);
    }

    // ─── Confidence scoring ───
    // Heuristic confidence score (0-100) based on reply quality signals.
    // Used by the AI Auto Reply Approval feature: if confidence < threshold,
    // the reply is queued for human approval instead of being sent automatically.
    let confidence = 85;  // Default high confidence
    if (!text || !text.trim()) {
      confidence = 0;
    } else {
      const lowerText = text.toLowerCase();
      // Lower confidence for hedge words / uncertainty
      if (/i'm not sure|i don't know|i cannot|unfortunately|i'm unable|let me check|i think|maybe|perhaps/.test(lowerText)) {
        confidence -= 25;
      }
      // Lower confidence for very short replies (likely unhelpful)
      if (text.trim().length < 20) {
        confidence -= 20;
      }
      // Lower confidence for fallback replies (provider failures)
      if (lastError && !toolCalls) {
        confidence -= 30;
      }
      // Higher confidence for replies that include product/order specifics
      if (toolCalls && toolCalls.length > 0) {
        confidence += 5;  // Tool usage = grounded response
      }
      // Higher confidence for appropriate length (50-500 chars)
      if (text.trim().length >= 50 && text.trim().length <= 500) {
        confidence += 5;
      }
      // Lower confidence if escalation is needed
      if (needsHumanAttention) {
        confidence -= 20;
      }
    }
    confidence = Math.max(0, Math.min(100, confidence));

    return { reply: text, intent, sentiment, toolCalls, needsHumanAttention, escalationReason, confidence, abTestVariant: abTestVariant?.name || null, abTestId };
  } catch (err) {
    console.error("Error generating AI reply:", err);
    // CRITICAL: Never return null reply — the customer must always get some response.
    // Previously this returned reply: null which meant the processor silently skipped
    // the reply, leaving the customer with NO response at all.
    const fallbackReplies = {
      sales: `Thank you for your interest! I'm currently experiencing high demand. A team member will follow up with you shortly to help you with your request.`,
      support: `I appreciate your patience! I'm having trouble connecting right now. Our support team has been notified and will get back to you shortly.`,
      order_tracking: `I'm having trouble accessing order information right now. Our team has been notified and will update you on your order status shortly.`,
      general: `Thanks for reaching out! I'm experiencing some connectivity issues right now, but our team has been notified and will respond to you shortly.`,
    };
    return { reply: fallbackReplies.general, intent: "general", sentiment: "neutral", toolCalls: null, needsHumanAttention: false, escalationReason: null };
  }
}

/**
 * Analyze customer intent from their message using fast routing
 */
export async function analyzeIntent(message) {
  try {
     const result = await routeMessage(message);
     const intent = typeof result === "string" ? result : result.intent;
     const sentiment = typeof result === "string" ? "neutral" : (result.sentiment || "neutral");
     return { intent, sentiment };
  } catch {
    return { intent: "general", sentiment: "neutral" };
  }
}
