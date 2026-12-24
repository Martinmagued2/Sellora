import { describe, it, expect } from "vitest";
import {
  rankCustomerMemories,
  detectPurchaseIntent,
  rankPersonalizedProducts,
  buildProactiveFollowUpSuggestions,
} from "@/lib/ai/customer-rag";
import { extractCustomerMemoriesFromMessage } from "@/lib/ai/customer-memory";

describe("Customer Intelligence & Advanced RAG", () => {
  describe("rankCustomerMemories()", () => {
    it("prioritizes explicit statements over low-confidence inferred memories for the same topic", () => {
      const memories = [
        {
          id: "m1",
          category: "preference_size",
          memory_key: "preferred_size",
          memory_value: "L",
          provenance: "inferred",
          confidence: 0.6,
          updated_at: new Date().toISOString(),
        },
        {
          id: "m2",
          category: "preference_size",
          memory_key: "preferred_size",
          memory_value: "42",
          provenance: "explicit",
          confidence: 0.95,
          updated_at: new Date().toISOString(),
        },
      ];
      const ranked = rankCustomerMemories(memories, "Do you have sneakers in my size?");
      expect(ranked[0].id).toBe("m2");
      expect(ranked[0].memory_value).toBe("42");
    });

    it("ranks query-relevant memories above unrelated ones", () => {
      const memories = [
        {
          id: "lang",
          category: "preference_language",
          memory_key: "communication_language",
          memory_value: "en",
          provenance: "observed",
          confidence: 0.85,
          updated_at: new Date().toISOString(),
        },
        {
          id: "color",
          category: "preference_color",
          memory_key: "preferred_color",
          memory_value: "black sneakers",
          provenance: "explicit",
          confidence: 0.95,
          updated_at: new Date().toISOString(),
        },
      ];
      const ranked = rankCustomerMemories(memories, "Recommend black sneakers for me");
      expect(ranked[0].id).toBe("color");
    });
  });

  describe("detectPurchaseIntent()", () => {
    it("does NOT confuse casual 'just browsing' with high buying intent", () => {
      const res = detectPurchaseIntent({
        message: "How much is this? Just browsing for now, not buying today.",
      });
      expect(res.score).toBeLessThanOrEqual(20);
      expect(["none", "low"]).toContain(res.level);
    });

    it("detects high / ready_to_buy intent when customer asks about delivery, payment, and availability", () => {
      const res = detectPurchaseIntent({
        message: "Is size 42 available? Do you deliver to New Cairo and accept Cash on Delivery?",
        recentCustomerMessages: ["I want to buy the black sneakers"],
        discussedProductsCount: 2,
      });
      expect(res.score).toBeGreaterThanOrEqual(75);
      expect(res.level).toBe("ready_to_buy");
      expect(res.signals.length).toBeGreaterThanOrEqual(3);
    });
  });

  describe("rankPersonalizedProducts()", () => {
    it("excludes out-of-stock products and ranks real in-stock matches by preferences & budget", () => {
      const products = [
        { id: "p1", name: "Black Leather Sneakers", category: "Footwear", price: 450, stock: 8, variants: [{ name: "42", stock: 3 }] },
        { id: "p2", name: "Luxury Gold Watch", category: "Watches", price: 8500, stock: 5, variants: [] },
        { id: "p3", name: "Black Running Sneakers", category: "Footwear", price: 400, stock: 0, variants: [] },
      ];
      const memories = [
        { category: "preference_color", memory_value: "black" },
        { category: "preference_size", memory_value: "42" },
        { category: "preference_budget", memory_value: "500 EGP" },
      ];
      const ranked = rankPersonalizedProducts({ products, memories, orders: [], query: "sneakers", limit: 5 });
      expect(ranked.map((p) => p.id)).not.toContain("p3"); // Out of stock excluded
      expect(ranked[0].id).toBe("p1");
      expect(ranked[0].matchReasons.length).toBeGreaterThan(0);
    });
  });

  describe("extractCustomerMemoriesFromMessage() behavioral extensions", () => {
    it("extracts price sensitivity and discussed real catalog products", () => {
      const catalog = [{ id: "p1", name: "Black Leather Bag" }];
      const mems = extractCustomerMemoriesFromMessage(
        "Do you have something affordable like the Black Leather Bag?",
        catalog
      );
      expect(mems.some((m) => m.category === "price_sensitivity")).toBe(true);
      expect(mems.some((m) => m.category === "considered_product" && m.memoryValue === "Black Leather Bag")).toBe(true);
    });
  });

  describe("buildProactiveFollowUpSuggestions()", () => {
    it("prioritizes unresolved escalations and suggests high-intent follow-ups", () => {
      const suggestions = buildProactiveFollowUpSuggestions({
        customer: { name: "Omar" },
        memories: [{ category: "considered_product", memory_value: "Denim Jeans" }],
        orders: [],
        conversations: [{ status: "needs_attention", escalation_status: "open", escalation_reason: "Delayed shipment" }],
        intent: { level: "high", score: 65, summary: "High buying intent" },
      });
      expect(suggestions[0].type).toBe("unresolved_complaint");
      expect(suggestions.some((s) => s.type === "high_intent_followup")).toBe(true);
    });
  });
});
