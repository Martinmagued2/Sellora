import { generateText, stepCountIs } from "ai";
import { routeMessage } from "./router";
import { createSalesTools, createSupportTools, createOrderTrackerTools } from "./tools";
import {
  getSalesAgentPrompt,
  getSupportAgentPrompt,
  getOrderTrackerAgentPrompt,
  buildPersonalityFromSettings,
  buildOffTopicRefusal,
} from "./agents";
import { loadSharedBusinessContext, formatBusinessContextForPrompt } from "./context";
import { buildSecurityRefusal, inspectAiOutput } from "./security";
import { buildFullProviderChain, recordKeyFailure, recordKeySuccess } from "./provider-chain";

/**
 * Consolidated Chat Simulator (Phase 2 Consolidation)
 *
 * Delegates directly to Sellora's single authoritative Shared Business Context,
 * Hybrid Agent Router, Security Guardrails, and Output Inspector so simulator
 * behavior matches live multi-channel AI behavior 1-to-1.
 */
export async function simulateChat(accountId, messages) {
  if (
    !process.env.GROQ_API_KEY &&
    !process.env.GROQ_API_KEYS &&
    !process.env.GOOGLE_GENERATIVE_AI_API_KEY &&
    !process.env.GOOGLE_API_KEYS &&
    !process.env.OPENAI_API_KEY &&
    !process.env.OPENAI_API_KEYS &&
    !process.env.NVIDIA_API_KEY &&
    !process.env.NVIDIA_API_KEYS &&
    !process.env.OPENROUTER_API_KEY &&
    !process.env.VECTORENGINE_API_KEY
  ) {
    return "AI is not configured yet. Please add your API keys in settings.";
  }

  try {
    const formattedMessages = (messages || [])
      .filter((msg) => msg?.content && String(msg.content).trim())
      .map((msg) => ({
        role: msg.role === "user" ? "user" : "assistant",
        content: String(msg.content),
      }));

    if (formattedMessages.length === 0) {
      return "I didn't catch that. Could you please send your message again?";
    }

    const latestMessage = formattedMessages[formattedMessages.length - 1].content;
    const priorHistory = formattedMessages.slice(0, -1).map((m) => ({
      role: m.role,
      direction: m.role === "user" ? "incoming" : "outgoing",
      content: m.content,
    }));

    const routeResult = await routeMessage(latestMessage, priorHistory, { allowLlm: true });
    const intent = typeof routeResult === "string" ? routeResult : routeResult?.intent || "sales";
    const activeAgent =
      intent === "support" ? "support" : intent === "order_tracking" ? "order_tracking" : "sales";

    const sharedContext = await loadSharedBusinessContext({
      accountId,
      customerId: null,
      agent: activeAgent,
      customerMessage: latestMessage,
      conversationHistory: priorHistory,
    });

    const account = sharedContext.account;
    if (!account) {
      throw new Error("Account not found");
    }

    const businessName = account.business_name || "our store";
    const plan = account.plan || "starter";

    if (intent === "security_refusal") {
      return buildSecurityRefusal(businessName, latestMessage);
    }
    if (intent === "off_topic") {
      return buildOffTopicRefusal(businessName, latestMessage);
    }

    const personality = buildPersonalityFromSettings(account);
    const dummyCustomerId = "00000000-0000-0000-0000-000000000000";

    let systemPrompt = "";
    let tools = {};
    if (activeAgent === "support") {
      systemPrompt = getSupportAgentPrompt(businessName, personality);
      tools = createSupportTools(accountId, dummyCustomerId);
    } else if (activeAgent === "order_tracking") {
      systemPrompt = getOrderTrackerAgentPrompt(businessName, personality);
      tools = createOrderTrackerTools(accountId, dummyCustomerId);
    } else {
      systemPrompt = getSalesAgentPrompt(businessName, account.country || "Egypt", personality);
      tools = createSalesTools(accountId, dummyCustomerId);
    }

    const fullSystemPrompt =
      systemPrompt + formatBusinessContextForPrompt(sharedContext, { agent: activeAgent });
    const storePoliciesText = (sharedContext.policies || []).map((p) => `${p.title}: ${p.content}`).join("\n");

    const providerChain = buildFullProviderChain();
    if (providerChain.length === 0) {
      throw new Error("No AI providers available.");
    }

    let text = "";
    let toolResults = [];
    let lastError = null;

    for (const provider of providerChain) {
      try {
        const result = await generateText({
          model: provider.model,
          system: fullSystemPrompt,
          messages: formattedMessages,
          tools,
          stopWhen: stepCountIs(plan === "starter" ? 2 : 4),
        });
        if (result.text && result.text.trim() && !/<tool_call>|<function=[^>]+>/i.test(result.text)) {
          text = result.text;
          toolResults = Array.isArray(result.toolResults) ? result.toolResults : [];
          if (provider._provider !== undefined) recordKeySuccess(provider._provider, provider._keyIndex);
          break;
        }
      } catch (providerError) {
        lastError = providerError;
        if (provider._provider !== undefined) recordKeyFailure(provider._provider, provider._keyIndex, providerError);
      }

      try {
        const result = await generateText({
          model: provider.model,
          system: fullSystemPrompt,
          messages: formattedMessages,
          stopWhen: stepCountIs(1),
        });
        if (result.text && result.text.trim() && !/<tool_call>|<function=[^>]+>/i.test(result.text)) {
          text = result.text;
          if (provider._provider !== undefined) recordKeySuccess(provider._provider, provider._keyIndex);
          break;
        }
      } catch (providerError) {
        lastError = providerError;
        if (provider._provider !== undefined) recordKeyFailure(provider._provider, provider._keyIndex, providerError);
      }
    }

    if (!text || !text.trim()) {
      console.error("[simulateChat] All providers failed. Last error:", lastError?.message);
      return "I'm having trouble connecting right now. Please try again in a moment.";
    }

    // Strip internal escalation tags & enforce Phase 11 output sanitizer
    text = text.replace(/\[ESCALATE:\s*.+?\]/gi, "").trim();
    const inspected = inspectAiOutput({
      text,
      businessName,
      customerMessage: latestMessage,
      toolResults,
      storePoliciesText,
    });
    return inspected.text;
  } catch (error) {
    console.error("AI simulateChat error:", error.message);
    if (error.message?.includes("Account not found")) {
      return "Your account is still being set up. Please try again in a moment.";
    }
    if (error.message?.includes("SAFETY")) {
      return "I can't process that message. Please try asking something else.";
    }
    if (error.message?.includes("quota") || error.message?.includes("429")) {
      return "We're experiencing high demand right now. Please try again in a few minutes.";
    }
    return "I'm having trouble connecting right now. A team member will follow up with you shortly.";
  }
}
