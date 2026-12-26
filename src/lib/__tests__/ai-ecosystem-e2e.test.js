import { describe, it, expect } from "vitest";
import {
  extractCustomerMemoriesFromMessage,
  containsSensitiveMemoryData,
  formatMemoriesForPrompt,
  CATEGORY_TO_MEMORY_TYPE,
} from "@/lib/ai/customer-memory";
import {
  rankCustomerMemories,
  detectPurchaseIntent,
  rankPersonalizedProducts,
  buildProactiveFollowUpSuggestions,
  computeLexicalRelevance,
} from "@/lib/ai/customer-rag";
import { normalizeEscalationDetails } from "@/lib/ai/reply-helpers";
import { computeAgentAnalytics } from "@/lib/ai/analytics";
import { redactSensitiveMetadata, classifyAgentError } from "@/lib/ai/observability";
import {
  isWithinQuietHours,
  checkChannelMessagingEligibility,
  generateProactiveMessage,
} from "@/lib/ai/proactive-workflows";
import { inspectAiOutput } from "@/lib/ai/security";

describe("Sellora Complete AI Ecosystem — 20-Scenario Verification Suite", () => {
  it("1. New customer with no memory produces clean empty prompt context", () => {
    expect(formatMemoriesForPrompt([])).toBe("");
    const intent = detectPurchaseIntent({ message: "Hello!" });
    expect(intent.level).toBe("none");
    expect(intent.score).toBe(0);
  });

  it("2. Returning customer with existing memories ranks & injects provenance-labeled context", () => {
    const memories = [
      { id: "1", category: "preference_size", memory_key: "preferred_size", memory_value: "42", provenance: "explicit", confidence: 0.95, updated_at: new Date().toISOString() },
      { id: "2", category: "preference_color", memory_key: "preferred_color", memory_value: "black", provenance: "explicit", confidence: 0.95, updated_at: new Date().toISOString() },
    ];
    const prompt = formatMemoriesForPrompt(memories);
    expect(prompt).toContain("[explicit]");
    expect(prompt).toContain("42");
    expect(prompt).toContain("black");
  });

  it("3. Contradictory preferences: explicit customer statement outranks inferred preference", () => {
    const ranked = rankCustomerMemories(
      [
        { id: "inf", category: "preference_color", memory_key: "preferred_color", memory_value: "blue", provenance: "inferred", confidence: 0.65, updated_at: new Date().toISOString() },
        { id: "exp", category: "preference_color", memory_key: "preferred_color", memory_value: "black", provenance: "explicit", confidence: 0.95, updated_at: new Date().toISOString() },
      ],
      "show me shoes in my preferred color"
    );
    expect(ranked[0].id).toBe("exp");
  });

  it("4. Customer changing preferences extracts high-confidence customer_correction memory", () => {
    const extracted = extractCustomerMemoriesFromMessage("Actually I prefer size XL now instead of M");
    const sizeMem = extracted.find((m) => m.category === "preference_size");
    expect(sizeMem).toBeTruthy();
    expect(sizeMem.memoryValue).toBe("XL");
    expect(sizeMem.source).toBe("customer_correction");
    expect(sizeMem.confidence).toBeGreaterThanOrEqual(0.95);
  });

  it("5. Customer asking about previously discussed product boosts that product in recommendations", () => {
    const products = [
      { id: "p1", name: "Black Running Shoes", category: "Footwear", price: 650, stock: 12 },
      { id: "p2", name: "Silk Scarf", category: "Accessories", price: 300, stock: 20 },
    ];
    const memories = [{ category: "considered_product", memory_value: "Black Running Shoes" }];
    const ranked = rankPersonalizedProducts({ products, memories, orders: [], query: "still thinking about it", limit: 3 });
    expect(ranked[0].id).toBe("p1");
    expect(ranked[0].matchReasons).toContain("Previously discussed by customer");
  });

  it("6. Customer asking about unavailable / out-of-stock product excludes zero-stock items", () => {
    const products = [
      { id: "p1", name: "Limited Jacket", category: "Clothing", price: 900, stock: 0 },
      { id: "p2", name: "Classic Denim Jacket", category: "Clothing", price: 850, stock: 4 },
    ];
    const ranked = rankPersonalizedProducts({ products, memories: [], orders: [], query: "jacket", limit: 5 });
    expect(ranked.map((p) => p.id)).toEqual(["p2"]);
  });

  it("7. Customer order inquiry & purchase intent scoring detects buying readiness", () => {
    const intent = detectPurchaseIntent({
      message: "I want to order the denim jacket, is size L available and do you accept Cash on Delivery to Cairo?",
      discussedProductsCount: 2,
    });
    expect(intent.level).toBe("ready_to_buy");
    expect(intent.score).toBeGreaterThanOrEqual(75);
  });

  it("8. Customer complaint generates actionable escalation category & explanation", () => {
    const esc = normalizeEscalationDetails({
      reason: "Escalated by AI",
      sentiment: "urgent",
      customerMessage: "My order arrived damaged and I want a refund!",
    });
    expect(esc.category).toBe("refund_request");
    expect(esc.explanation).not.toMatch(/^escalated by ai$/i);
  });

  it("9. Human escalation normalizes human-request triggers clearly", () => {
    const esc = normalizeEscalationDetails({
      reason: "Customer asked for a manager",
      category: "human_request",
    });
    expect(esc.category).toBe("human_request");
    expect(esc.explanation.toLowerCase()).toContain("manager");
  });

  it("10 & 11. Sensitive credentials/PII are blocked from memory and redacted in observability logs", () => {
    expect(containsSensitiveMemoryData("my card is 4532 1234 5678 9012")).toBe(true);
    expect(containsSensitiveMemoryData("password: supersecret123")).toBe(true);
    const redacted = redactSensitiveMetadata({
      api_key: "sk-1234567890abcdefghij",
      note: "token enc:v1:abc123.xyz",
      safeField: "ok",
    });
    expect(redacted.api_key).toBe("[REDACTED]");
    expect(redacted.note).toContain("[REDACTED]");
    expect(redacted.safeField).toBe("ok");
  });

  it("12. Memory tier classification maps all 5 memory types accurately", () => {
    expect(CATEGORY_TO_MEMORY_TYPE.preference_size).toBe("long_term");
    expect(CATEGORY_TO_MEMORY_TYPE.purchase_pattern).toBe("transactional");
    expect(CATEGORY_TO_MEMORY_TYPE.unresolved_issue).toBe("interaction");
    expect(CATEGORY_TO_MEMORY_TYPE.conversation_fact).toBe("short_term");
    expect(CATEGORY_TO_MEMORY_TYPE.considered_product).toBe("behavioral");
  });

  it("13. Hallucinated order claims are caught and neutralized by output safety inspection", () => {
    const inspected = inspectAiOutput({
      text: "Great! Your order #ORD-9999 has been created and confirmed!",
      businessName: "Sellora",
      customerMessage: "I want to buy this",
      toolResults: [], // No real create_order tool ran!
      storePoliciesText: "",
    });
    expect(inspected.issues.length).toBeGreaterThan(0);
  });

  it("14. Irrelevant historical context scores low lexical relevance and is filtered out", () => {
    const score = computeLexicalRelevance("black running sneakers size 42", "do you have chocolate cake?");
    expect(score).toBeLessThan(0.35);
  });

  it("15 & 16. Provider outage / timeout errors are accurately classified in observability", () => {
    expect(classifyAgentError("OpenRouter HTTP 429 rate limit exceeded").category).toBe("llm_failure");
    expect(classifyAgentError("Request timed out after 15000ms").category).toBe("timeout");
    expect(classifyAgentError("Tool failed", { toolFailure: true }).category).toBe("tool_failure");
  });

  it("17. RAG & Personalization telemetry aggregates cleanly in computeAgentAnalytics()", () => {
    const metrics = computeAgentAnalytics(
      [
        {
          conversation_id: "c1",
          agent_name: "sales",
          channel: "instagram",
          latency_ms: 800,
          retrieval_latency_ms: 120,
          memories_retrieved_count: 4,
          used_vector_search: true,
          personalization_used: true,
          hallucination_guard_triggered: false,
          order_created: true,
          order_revenue: 450,
          created_at: new Date().toISOString(),
        },
        {
          conversation_id: "c2",
          agent_name: "support",
          channel: "facebook",
          latency_ms: 600,
          retrieval_latency_ms: 80,
          memories_retrieved_count: 2,
          used_vector_search: false,
          personalization_used: true,
          hallucination_guard_triggered: true,
          escalated: true,
          created_at: new Date().toISOString(),
        },
      ],
      []
    );
    expect(metrics.rag.avgRetrievalLatencyMs).toBe(100);
    expect(metrics.rag.avgMemoriesPerReply).toBe(3);
    expect(metrics.rag.vectorSearchHitRatePct).toBe(50);
    expect(metrics.rag.personalizationRatePct).toBe(100);
    expect(metrics.rag.hallucinationGuardCount).toBe(1);
  });

  it("18 & 19 & 20. Proactive automation enforces quiet hours, Meta 24h window, consent, and safe messaging", () => {
    // Marketing without consent MUST be blocked
    const noConsent = checkChannelMessagingEligibility({
      channel: "whatsapp",
      lastIncomingAt: new Date(Date.now() - 2 * 3600000).toISOString(),
      hasMarketingConsent: false,
      requireMarketingConsent: true,
      isPromotional: true,
    });
    expect(noConsent.eligible).toBe(false);
    expect(noConsent.status).toBe("skipped_consent");

    // Outside Meta 24h window MUST be blocked
    const expiredWindow = checkChannelMessagingEligibility({
      channel: "instagram",
      lastIncomingAt: new Date(Date.now() - 30 * 3600000).toISOString(),
      hasMarketingConsent: true,
      requireMarketingConsent: false,
      isPromotional: false,
    });
    expect(expiredWindow.eligible).toBe(false);

    // Quiet hours check (23:00 UTC is inside 22 -> 09 UTC)
    const lateNight = new Date("2026-12-25T23:30:00Z");
    expect(isWithinQuietHours(lateNight, 22, 9, "UTC")).toBe(true);

    // Contextual proactive message generation & merchant suggestion
    const msg = generateProactiveMessage({ workflowType: "abandoned_purchase", customerName: "Omar" });
    expect(msg).toContain("Omar");
    const suggestions = buildProactiveFollowUpSuggestions({
      customer: { name: "Omar" },
      memories: [{ category: "considered_product", memory_value: "Denim Jeans" }],
      orders: [],
      conversations: [],
      intent: { level: "high", score: 65, summary: "High intent" },
    });
    expect(suggestions.length).toBeGreaterThan(0);
  });
});
