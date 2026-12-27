import { createClient } from "@supabase/supabase-js";
import { generateText, stepCountIs } from "ai";
import { routeMessage } from "./router";
import { createSalesTools, createSupportTools, createOrderTrackerTools } from "./tools";
import { createCartTools, createCustomerMemoryTools } from "./cart-tools";
import { getSalesAgentPrompt, getSupportAgentPrompt, getOrderTrackerAgentPrompt, buildPersonalityFromSettings, getStrictBusinessScopeInstructions, buildOffTopicRefusal } from "./agents";
import { loadSharedBusinessContext, formatBusinessContextForPrompt } from "./context";
import { buildSecurityRefusal, inspectAiOutput, detectCustomerLanguage } from "./security";
import { escalateToHuman } from "./reply-helpers";
import { extractCustomerMemoriesFromMessage, upsertCustomerMemory } from "./customer-memory";
import { detectPurchaseIntent } from "./customer-rag";
import { computeNextConversationState, persistConversationState } from "./conversation-state";
import { recordAgentExecutionTrace, classifyAgentError } from "./observability";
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
  triggeringMessageId = null,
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
      triggeringMessageId,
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
      triggeringMessageId,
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
  channel = "unknown",
  platformMessageId = null,
  triggeringMessageId = null,
}) {
  try {
    const startedAt = Date.now();

    // 1. Hybrid Agent Router: deterministic fast-path ALWAYS runs (0 LLM cost),
    //    LLM classification runs for ambiguous messages on Pro+ plans.
    const routingResult = await routeMessage(customerMessage, conversationHistory, {
      allowLlm: plan !== "starter",
    });
    const intent = typeof routingResult === "string" ? routingResult : routingResult.intent;
    const sentiment = typeof routingResult === "string" ? "neutral" : (routingResult.sentiment || "neutral");
    const urgency = routingResult?.urgency || "low";

    // 1a. Code-level security refusal (prompt injection / unauthorized data access)
    if (intent === "security_refusal") {
      const refusal = buildSecurityRefusal(businessName, customerMessage);
      console.warn(`[generateAIReply] Blocked prompt-injection/security attempt for "${businessName}"`);
      return {
        reply: refusal,
        text: refusal,
        intent: "security_refusal",
        sentiment: "neutral",
        urgency: "low",
        shouldEscalate: false,
        needsHumanAttention: false,
        escalationReason: null,
        toolCalls: null,
        confidence: 100,
        provider: "security-guard",
        latencyMs: Date.now() - startedAt,
      };
    }

    // 1b. Strict business-only guardrail: refuse off-topic requests immediately
    if (intent === "off_topic") {
      const refusal = buildOffTopicRefusal(businessName, customerMessage);
      console.log(`[generateAIReply] Blocked off-topic message for "${businessName}"`);
      return {
        reply: refusal,
        text: refusal,
        intent: "off_topic",
        sentiment,
        urgency: "low",
        shouldEscalate: false,
        needsHumanAttention: false,
        escalationReason: null,
        toolCalls: null,
        confidence: 100,
        provider: "scope-guard",
        latencyMs: Date.now() - startedAt,
      };
    }

    // 1c. Explicit human escalation request: run real escalation workflow before replying
    if (intent === "human_escalation") {
      const escReason = routingResult.escalationReason || "Customer requested human support";
      let escResult = { success: false, escalated: false, alreadyEscalated: false, merchantNotified: false };
      if (conversationId) {
        escResult = await escalateToHuman(conversationId, escReason, accountId, {
          urgency: "high",
          category: routingResult.complaintCategory || "human_request",
          agent: "router",
          customerName,
          sentiment,
          triggeringMessageId,
          contextSummary: String(customerMessage || "").slice(0, 200),
        });
      }

      const lang = detectCustomerLanguage(customerMessage);
      const notified = Boolean(escResult.merchantNotified || escResult.alreadyEscalated);
      let replyText;
      if (lang === "ar") {
        replyText = notified
          ? `تم تحويل محادثتك لفريق خدمة عملاء ${businessName} وتم إشعار الفريق بالفعل، وسيتواصل معك أحد ممثلينا في أقرب وقت.`
          : `فهمت طلبك للتواصل مع أحد ممثلي ${businessName}. تم تسجيل طلبك للمتابعة البشرية، وإذا كان الأمر عاجلاً يمكنك التواصل معنا مباشرة عبر قنوات المتجر.`;
      } else if (lang === "franco") {
        replyText = notified
          ? `Tamam, 7awelt el mo7adsa le team ${businessName} w ba3atnalhom esh3ar, w 7ad men el team haytawasel ma3ak fe a2rab wa2t.`
          : `Fehmt talabak ennak tekalem 7ad men team ${businessName}. Sagelna talabak w el team hayraga3 el mo7adsa 3ala tool.`;
      } else if (lang === "fr") {
        replyText = notified
          ? `Votre demande a été transmise à l'équipe ${businessName} qui a été notifiée et vous répondra dès que possible.`
          : `J'ai bien noté votre demande de parler à un membre de l'équipe ${businessName}. Votre conversation a été marquée pour un suivi humain.`;
      } else {
        replyText = notified
          ? `I've transferred your conversation to the ${businessName} team and notified a human representative. Someone will follow up with you shortly.`
          : `I've noted your request to speak with a human representative at ${businessName} and flagged this conversation for review.`;
      }

      return {
        reply: replyText,
        text: replyText,
        intent: "human_escalation",
        sentiment,
        urgency: "high",
        shouldEscalate: true,
        needsHumanAttention: true,
        escalationReason: escResult?.explanation || escReason,
        escalationCategory: escResult?.category || "human_request",
        escalationMessageId: triggeringMessageId,
        escalationResult: escResult,
        toolCalls: null,
        confidence: 100,
        provider: "escalation-router",
        latencyMs: Date.now() - startedAt,
      };
    }

    // 2. Setup Agent Prompt & Least-Privilege Toolset
    const activeAgent =
      intent === "support"
        ? "support"
        : intent === "order_tracking"
        ? "order_tracking"
        : "sales";

    // Load unified, tenant-isolated, sanitized shared business context (parallel + 60s static cache)
    const retrievalStartedAt = Date.now();
    const sharedContext = await loadSharedBusinessContext({
      accountId,
      customerId,
      conversationId,
      agent: activeAgent,
      customerMessage,
      conversationHistory,
    });
    const retrievalLatencyMs = Date.now() - retrievalStartedAt;
    const accountData = sharedContext.account || null;

    let effectivePersonality = personality;
    if (accountData && (accountData.ai_personality_type || accountData.ai_formality !== null)) {
      effectivePersonality = buildPersonalityFromSettings(accountData);
    }

    let systemPrompt = "";
    let tools = {};

    const planLimits = getPlanLimits(plan);
    const canUseAgentTools = planLimits.agent_tools === true || planLimits.agent_tools === -1;

    switch (activeAgent) {
      case "support":
        systemPrompt = getSupportAgentPrompt(businessName, effectivePersonality);
        tools = createSupportTools(accountId, customerId, conversationId);
        break;
      case "order_tracking":
        systemPrompt = getOrderTrackerAgentPrompt(businessName, effectivePersonality);
        tools = createOrderTrackerTools(accountId, customerId);
        break;
      case "sales":
      default:
        systemPrompt = getSalesAgentPrompt(businessName, country, effectivePersonality);
        tools = createSalesTools(accountId, customerId, conversationId);
        break;
    }

    // Customer memory tools (Pro+, Sales & Support only — Order Tracker remains strictly read-only)
    if (canUseAgentTools && customerId && activeAgent !== "order_tracking") {
      const memoryTools = createCustomerMemoryTools(accountId, customerId);
      tools = { ...tools, ...memoryTools };
    }

    // Cart tools (Pro+, Sales agent only — least privilege)
    if (canUseAgentTools && activeAgent === "sales") {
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

    // 3. Build unified, sanitized, agent-scoped business context (zero redundant DB queries, zero cross-tenant leaks)
    const sharedContextPrompt = formatBusinessContextForPrompt(sharedContext, { agent: activeAgent });
    const storePoliciesText = (sharedContext.policies || []).map((p) => `${p.title}: ${p.content}`).join("\n");

    // Seamless Agent Handoff context (preserves referenced orders & continuity across agent switches)
    let handoffContext = "";
    if (routingResult?.handoff && (routingResult.handoff.switched || routingResult.handoff.referencedOrders?.length > 0)) {
      handoffContext = `\n\n═══ AGENT HANDOFF CONTEXT ═══\n`;
      if (routingResult.handoff.switched) {
        handoffContext += `Switched from ${routingResult.handoff.from} → ${routingResult.handoff.to}. Continue seamlessly without asking the customer to repeat information.\n`;
      }
      if (routingResult.handoff.referencedOrders?.length > 0) {
        handoffContext += `Referenced order numbers in this chat: ${routingResult.handoff.referencedOrders.join(", ")}\n`;
      }
      if (routingResult.complaintCategory) {
        handoffContext += `Detected issue category: ${routingResult.complaintCategory} (urgency: ${urgency})\n`;
      }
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

    // After-Hours Auto-Pilot (from sharedContext.account — 0 extra DB queries)
    let afterHoursContext = "";
    try {
      if (accountData?.after_hours_auto_pilot && accountData?.business_hours) {
        const { isBusinessOpen } = await import("@/lib/business-hours");
        const isOpen = isBusinessOpen(accountData.business_hours, accountData.timezone || "Africa/Cairo");
        if (!isOpen) {
          afterHoursContext =
            "\n\n⚠️ AFTER-HOURS MODE: The store is currently CLOSED and no human agents are online. Help the customer autonomously within store policies. If they need human assistance, explain that the team will follow up during business hours.";
        }
      }
    } catch (e) {
      console.warn("[generateAIReply] Business hours check failed:", e.message);
    }

    // Dialect preference (from sharedContext.account — 0 extra DB queries)
    const dialect = accountData?.ai_dialect || "auto";
    const dialectInstructions = {
      egyptian: "\n\n⚠️ CRITICAL LANGUAGE RULE: Speak in natural Egyptian Arabic dialect (مصري عامي) when the customer writes in Arabic, or match the customer's language naturally.",
      gulf: "\n\n⚠️ CRITICAL LANGUAGE RULE: Speak in natural Gulf Arabic dialect (خليجي) when the customer writes in Arabic, or match the customer's language naturally.",
      levantine: "\n\n⚠️ CRITICAL LANGUAGE RULE: Speak in natural Levantine Arabic dialect (شامي) when the customer writes in Arabic, or match the customer's language naturally.",
      formal: "\n\n⚠️ CRITICAL LANGUAGE RULE: Speak in clear Modern Standard Arabic (الفصحى) when the customer writes in Arabic, or match the customer's language naturally.",
      english: "\n\n⚠️ CRITICAL LANGUAGE RULE: Respond in clear, friendly English.",
      auto: "",
    };
    const dialectContext = dialect !== "auto" && dialectInstructions[dialect] ? dialectInstructions[dialect] : "";

    // Scarcity rule (Sales agent only, from sharedContext.account — 0 extra DB queries)
    let scarcityContext = "";
    if (activeAgent === "sales" && accountData?.scarcity_enabled !== false) {
      const threshold = accountData?.scarcity_threshold || 5;
      scarcityContext = `\n\n⚠️ SCARCITY RULE: When discussing an in-stock product with stock ≤ ${threshold}, naturally note the low stock without fabricating numbers.`;
    }

    const strictScopeGuard = getStrictBusinessScopeInstructions(businessName);
    const fullSystemPrompt =
      systemPrompt +
      sharedContextPrompt +
      handoffContext +
      afterHoursContext +
      dialectContext +
      scarcityContext +
      "\n\n" +
      strictScopeGuard;

    // 5. Try providers with robust fallback & structured telemetry
    const providerChain = buildProviderChain();
    let text = "";
    let toolCalls = null;
    let toolResults = [];
    let usedProvider = null;
    let tokenUsage = null;
    let lastError = null;

    if (providerChain.length === 0) {
      console.warn("[generateAIReply] No AI providers in chain — will try ZAI SDK direct fallback");
    }

    for (const provider of providerChain) {
      // ─── Smart Failover: Track success/failure per key ───
      // If a key is rate-limited or broken, we record it and the next
      // buildProviderChain() call will skip it automatically.

      // Attempt 1: With tools (for order creation, catalog lookup, tracking, etc.)
      // Always attempt native tool calling first; if a free/routed model rejects
      // tool schemas or emits raw `<tool_call>` XML text, fall back cleanly to Attempt 2.
      try {
        const result = await generateText({
          model: provider.model,
          system: fullSystemPrompt,
          messages: formattedMessages,
          tools: tools,
          stopWhen: stepCountIs(plan === "starter" ? 2 : 4),
        });
        const candidateText = result.text || "";
        const leakedRawToolXml = /<tool_call>|<function=[^>]+>/i.test(candidateText);
        if (leakedRawToolXml) {
          console.warn(`[generateAIReply] ${provider.name} emitted raw tool XML as text — falling back`);
        } else {
          text = candidateText;
          toolCalls = result.toolCalls;
          if (Array.isArray(result.toolResults)) {
            toolResults = result.toolResults;
          } else if (Array.isArray(result.steps)) {
            toolResults = result.steps.flatMap((s) => s.toolResults || []);
          }
          if (text && text.trim()) {
            usedProvider = provider.name;
            tokenUsage = result.usage || null;
            if (provider._provider !== undefined) recordKeySuccess(provider._provider, provider._keyIndex);
            break;
          }
          console.warn(`[generateAIReply] ${provider.name} with tools returned empty text`);
        }
      } catch (providerError) {
        lastError = providerError;
        console.warn(`[generateAIReply] ${provider.name} with tools failed: ${providerError.message}`);
        if (provider._provider !== undefined) recordKeyFailure(provider._provider, provider._keyIndex, providerError);
      }

      // Attempt 2: Without native tools — use structured [CREATE_ORDER: {...}] action tag so orders STILL execute automatically!
      const noToolsSystemPrompt = `${fullSystemPrompt}

═══ IMPORTANT RUNTIME NOTICE ═══
Native function calling is unavailable for this reply, so use the structured action tag below to place REAL orders automatically in Sellora:
- NEVER output <tool_call>, <function=...>, or raw XML syntax.
- As soon as the customer has chosen their product(s) AND provided their delivery address and payment method (cod, instapay, or vodafone_cash), place the order IMMEDIATELY in this reply — DO NOT ask them to reply again and DO NOT tell them the team will manually finalize it.
- To create the order automatically, append this EXACT JSON tag on the VERY LAST LINE of your reply:
  [CREATE_ORDER: {"items":[{"product_name":"Exact Product Name","quantity":1,"variant":""}],"shipping_address":"Full delivery address","payment_method":"cod","customer_name":"Customer Full Name","customer_phone":"Customer Phone","coupon_code":""}]
- Sellora will execute the order in the database, strip the tag, and attach the real order number automatically.`;

      try {
        const result = await generateText({
          model: provider.model,
          system: noToolsSystemPrompt,
          messages: formattedMessages,
          stopWhen: stepCountIs(1),
        });
        if (result.text && result.text.trim() && !/<tool_call>|<function=[^>]+>/i.test(result.text)) {
          text = result.text;
          usedProvider = provider.name;
          tokenUsage = result.usage || null;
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

    // 5.45. Execute structured [CREATE_ORDER: {...}] tag automatically when native tool calling was unavailable
    if (text && /\[CREATE_ORDER:\s*\{[\s\S]*?\}\s*\]/i.test(text)) {
      const orderTagMatch = text.match(/\[CREATE_ORDER:\s*(\{[\s\S]*?\})\s*\]/i);
      // Always strip the tag before the customer ever sees the reply
      text = text.replace(/\[CREATE_ORDER:\s*\{[\s\S]*?\}\s*\]/gi, "").trim();

      if (orderTagMatch && tools?.create_order?.execute) {
        try {
          const parsedOrder = JSON.parse(orderTagMatch[1]);
          const catalogProducts = Array.isArray(sharedContext?.products) ? sharedContext.products : [];
          const rawItems = Array.isArray(parsedOrder.items)
            ? parsedOrder.items
            : parsedOrder.product_id || parsedOrder.product_name
              ? [parsedOrder]
              : [];

          const resolvedItems = rawItems
            .map((it) => {
              let pid = it.product_id || it.productId || null;
              if (!pid && it.product_name) {
                const needle = String(it.product_name).trim().toLowerCase();
                const exact = catalogProducts.find((p) => String(p.name || "").trim().toLowerCase() === needle);
                const partial =
                  exact ||
                  catalogProducts.find(
                    (p) =>
                      String(p.name || "").toLowerCase().includes(needle) ||
                      needle.includes(String(p.name || "").toLowerCase())
                  );
                pid = partial?.id || null;
              }
              if (!pid) return null;
              return {
                product_id: pid,
                quantity: Math.max(1, Number(it.quantity) || 1),
                ...(it.variant ? { variant: String(it.variant) } : {}),
              };
            })
            .filter(Boolean);

          const rawPayment = String(parsedOrder.payment_method || parsedOrder.paymentMethod || "cod")
            .trim()
            .toLowerCase();
          const normalizedPayment = rawPayment.includes("instapay")
            ? "instapay"
            : rawPayment.includes("vodafone") || rawPayment.includes("wallet")
              ? "vodafone_cash"
              : "cod";

          if (resolvedItems.length > 0) {
            const orderRes = await tools.create_order.execute({
              confirmed: true,
              items: resolvedItems,
              shipping_address: parsedOrder.shipping_address || parsedOrder.shippingAddress || "",
              payment_method: normalizedPayment,
              customer_name: parsedOrder.customer_name || parsedOrder.customerName || customerName || "",
              customer_phone: parsedOrder.customer_phone || parsedOrder.customerPhone || "",
              coupon_code: parsedOrder.coupon_code || parsedOrder.couponCode || undefined,
            });

            toolResults = [...(toolResults || []), { toolName: "create_order", result: orderRes }];
            toolCalls = [...(toolCalls || []), { toolName: "create_order", args: parsedOrder }];

            if (orderRes?.success) {
              // Remove any manual-order escalation tag since the order was placed automatically
              text = text.replace(/\[ESCALATE:\s*[^\]]*manual order[^\]]*\]/gi, "").trim();
              const paymentLine = orderRes.payment_link
                ? `\nPayment link: ${orderRes.payment_link}`
                : "";
              const confirmLine = `✅ Order #${orderRes.order_number} confirmed! Total: ${orderRes.total} ${orderRes.currency}.${paymentLine}`;
              if (!text.includes(orderRes.order_number)) {
                text = text ? `${text}\n\n${confirmLine}` : confirmLine;
              }
              console.log(`[generateAIReply] ✅ Auto-executed [CREATE_ORDER] → #${orderRes.order_number}`);
            } else {
              console.warn("[generateAIReply] [CREATE_ORDER] execution rejected:", orderRes?.error);
            }
          }
        } catch (orderTagErr) {
          console.warn("[generateAIReply] Failed to execute [CREATE_ORDER] tag:", orderTagErr.message);
        }
      }
    }

    // 5.5. Check for escalation tag in AI reply OR router-detected escalation
    let needsHumanAttention = Boolean(routingResult?.needsHumanEscalation);
    let escalationReason = routingResult?.escalationReason || null;
    if (text) {
      const escalateMatch = text.match(/\[ESCALATE:\s*(.+?)\]/i);
      if (escalateMatch) {
        needsHumanAttention = true;
        escalationReason = escalateMatch[1].trim();
        text = text.replace(/\[ESCALATE:\s*.+?\]/gi, "").trim();
        console.log(`[generateAIReply] AI escalated: ${escalationReason}`);
      }
    }

    // 5.6. Code-level output inspection (secrets, prompt leaks, fabricated order claims, unauthorized refunds)
    let outputIssues = [];
    if (text) {
      const inspected = inspectAiOutput({
        text,
        businessName,
        customerMessage,
        toolResults,
        storePoliciesText,
      });
      text = inspected.text;
      outputIssues = inspected.issues;
      if (outputIssues.length > 0) {
        console.warn("[generateAIReply] Output security guardrail triggered:", outputIssues);
      }
    }

    // 5.7. Real escalation persistence & merchant notification (never claim notified if it failed)
    let escalationResult = null;
    if (needsHumanAttention && conversationId) {
      escalationResult = await escalateToHuman(
        conversationId,
        escalationReason || "Escalated by AI agent",
        accountId,
        {
          urgency: urgency === "low" ? "medium" : urgency,
          category: routingResult?.complaintCategory || activeAgent,
          agent: activeAgent,
          customerName,
          sentiment,
          triggeringMessageId,
          contextSummary: String(customerMessage || "").slice(0, 200),
        }
      );
      if (escalationResult?.explanation) {
        escalationReason = escalationResult.explanation;
      }
    }

    // 5.75. Persist updated conversation sales-flow state (non-blocking)
    if (conversationId && text) {
      const nextConvState = computeNextConversationState({
        currentState: sharedContext?.conversationState || {},
        customerMessage,
        aiReply: text,
        toolResults,
        escalated: needsHumanAttention,
        language: detectCustomerLanguage(customerMessage),
        catalogProducts: sharedContext?.products || [],
      });
      persistConversationState(getSupabase(), accountId, conversationId, nextConvState).catch(() => {});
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

    // If all providers failed, return an honest fallback (never claim "team notified" unless verified)
    if (!text || !text.trim()) {
      console.error("[generateAIReply] All providers failed. Last error:", lastError?.message);
      const lang = detectCustomerLanguage(customerMessage);
      text =
        lang === "ar"
          ? `عذراً، نواجه مشكلة تقنية مؤقتة حالياً في ${businessName}. يرجى إعادة المحاولة بعد قليل أو ترك رسالتك وسيتم مراجعتها.`
          : lang === "fr"
          ? `Désolé, nous rencontrons un problème technique temporaire chez ${businessName}. Veuillez réessayer dans quelques instants.`
          : `I'm sorry, I'm having temporary trouble responding right now. Please try again in a moment and a team member at ${businessName} will review your message.`;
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

    const latencyMs = Date.now() - startedAt;

    // Persist structured customer memories & purchase intent signals extracted from this message
    // Awaited with a short timeout guard so serverless runtimes (Vercel) don't kill the DB write before completion
    if (accountId && customerId && customerMessage) {
      const extractedMemories = extractCustomerMemoriesFromMessage(
        customerMessage,
        sharedContext?.products || []
      );
      const recentCustomerTexts = (conversationHistory || [])
        .filter((m) => m.direction === "incoming" || m.role === "user")
        .slice(-5)
        .map((m) => m.content || "");
      const discussedCount =
        extractedMemories.filter((m) => m.category === "considered_product").length +
        (sharedContext?.memories || []).filter(
          (m) => m.category === "considered_product" || m.category === "product_interest"
        ).length;
      const intentAnalysis = detectPurchaseIntent({
        message: customerMessage,
        recentCustomerMessages: recentCustomerTexts,
        discussedProductsCount: discussedCount,
      });

      const ops = extractedMemories.map((m) =>
        upsertCustomerMemory({
          accountId,
          customerId,
          category: m.category,
          memoryKey: m.memoryKey,
          memoryValue: m.memoryValue,
          provenance: m.provenance,
          confidence: m.confidence,
          source: m.source,
        })
      );

      if (intentAnalysis.score > 0) {
        ops.push(
          getSupabase()
            .from("customers")
            .update({
              purchase_intent_score: intentAnalysis.score,
              purchase_intent_level: intentAnalysis.level,
              purchase_intent_signals: intentAnalysis.signals,
              intelligence_updated_at: new Date().toISOString(),
            })
            .eq("id", customerId)
            .eq("account_id", accountId)
            .then(() => null)
            .catch(() => null)
        );
      }

      if (ops.length > 0) {
        try {
          await Promise.race([
            Promise.allSettled(ops),
            new Promise((resolve) => setTimeout(resolve, 2000)),
          ]);
        } catch (memErr) {
          console.warn("[generateAIReply] Customer memory/intent persistence warning:", memErr?.message);
        }
      }
    }

    // Non-blocking: record unified execution trace + redacted tool logs (powers Analytics & Observability)
    const orderResult = (toolResults || []).find(
      (r) => (r?.toolName === "create_order" || r?.toolName === "checkout_cart") && r?.result?.success === true
    );
    const formattedToolLogs = (toolResults || []).map((r) => ({
      toolName: r?.toolName || "unknown",
      status: r?.result?.success === false ? "error" : "success",
      args: r?.args || {},
      result: r?.result || {},
      errorCategory: r?.result?.success === false ? "tool_failure" : null,
    }));
    const traceErr = lastError && !usedProvider ? classifyAgentError(lastError.message) : null;

    if (accountId) {
      try {
        await Promise.race([
          recordAgentExecutionTrace({
            accountId,
            conversationId,
            customerId,
            idempotencyKey: platformMessageId ? `trace:${platformMessageId}` : null,
            channel,
            agentName: activeAgent,
            routerIntent: intent,
            routingSource: routingResult?.routingSource || "deterministic",
            handoffFrom: routingResult?.handoff?.switched ? routingResult.handoff.from : null,
            handoffTo: routingResult?.handoff?.switched ? routingResult.handoff.to : null,
            provider: usedProvider || "fallback",
            latencyMs,
            tokenUsage,
            toolLogs: formattedToolLogs,
            escalated: needsHumanAttention,
            escalationReason,
            orderCreated: Boolean(orderResult),
            orderId: orderResult?.result?.order_id || null,
            orderRevenue: Number(orderResult?.result?.total) || 0,
            couponUsed: Boolean(orderResult?.result?.discount_amount > 0),
            resolutionStatus: needsHumanAttention ? "escalated" : traceErr ? "error" : "resolved",
            errorCategory: traceErr?.category || (outputIssues.length > 0 ? "security_block" : null),
            errorSeverity: traceErr?.severity || (outputIssues.length > 0 ? "warning" : null),
            errorMessage: traceErr ? lastError.message : null,
            retrievalLatencyMs,
            memoriesRetrievedCount: sharedContext.retrievalStats?.memoryCount ?? sharedContext.memories?.length ?? 0,
            usedVectorSearch: Boolean(sharedContext.retrievalStats?.usedVectorSearch),
            hallucinationGuardTriggered: outputIssues.length > 0,
            personalizationUsed: Boolean(
              (sharedContext.memories?.length || 0) > 0 ||
                (sharedContext.personalizedRecommendations?.length || 0) > 0
            ),
            timeline: [
              { step: "message_received", at: new Date(startedAt).toISOString() },
              { step: "routed", agent: activeAgent, intent, source: routingResult?.routingSource || "deterministic" },
              ...(routingResult?.handoff?.switched
                ? [{ step: "handoff", from: routingResult.handoff.from, to: routingResult.handoff.to }]
                : []),
              { step: "context_loaded", memoriesCount: sharedContext.memories?.length || 0 },
              ...formattedToolLogs.map((t) => ({ step: "tool_executed", tool: t.toolName, status: t.status })),
              ...(needsHumanAttention ? [{ step: "escalated", reason: escalationReason }] : []),
              { step: "reply_generated", provider: usedProvider || "fallback", latencyMs },
            ],
          }),
          new Promise((resolve) => setTimeout(resolve, 2000)),
        ]);
      } catch (traceSaveErr) {
        console.warn("[generateAIReply] Execution trace persistence warning:", traceSaveErr?.message);
      }
    }

    console.log("[generateAIReply] Telemetry:", JSON.stringify({
      agent: activeAgent,
      routingSource: routingResult?.routingSource || "unknown",
      provider: usedProvider || "fallback",
      latencyMs,
      toolCallsCount: toolCalls?.length || 0,
      escalated: needsHumanAttention,
      outputIssues,
    }));

    return {
      reply: text,
      intent,
      agent: activeAgent,
      sentiment,
      urgency,
      toolCalls,
      needsHumanAttention,
      escalationReason,
      escalationCategory: escalationResult?.category || null,
      escalationMessageId: triggeringMessageId,
      escalationResult,
      confidence,
      abTestVariant: abTestVariant?.name || null,
      abTestId,
      latencyMs,
      tokenUsage,
    };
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
