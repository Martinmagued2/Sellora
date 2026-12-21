import { describe, it, expect, vi, beforeEach } from "vitest";
import { normalizeEscalationDetails } from "@/lib/ai/reply-helpers";

describe("Escalation & Attention Handling", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("normalizeEscalationDetails()", () => {
    it("categorizes refund requests and preserves specific AI explanations", () => {
      const res = normalizeEscalationDetails({
        reason: "Customer explicitly requested a refund and requires human approval.",
        category: "support",
      });
      expect(res.category).toBe("refund_request");
      expect(res.explanation).toBe(
        "Customer explicitly requested a refund and requires human approval."
      );
    });

    it("categorizes payment discrepancies accurately", () => {
      const res = normalizeEscalationDetails({
        reason: "Customer reported a payment discrepancy on InstaPay that needs manual verification.",
      });
      expect(res.category).toBe("payment_issue");
      expect(res.explanation).toContain("payment discrepancy");
    });

    it("categorizes human-agent requests accurately", () => {
      const res = normalizeEscalationDetails({
        reason: "Customer explicitly asked to speak with a human agent.",
      });
      expect(res.category).toBe("human_request");
      expect(res.explanation).toContain("human agent");
    });

    it("replaces vague generic 'Escalated by AI' reasons with specific actionable explanations", () => {
      const res = normalizeEscalationDetails({
        reason: "Escalated by AI",
        sentiment: "urgent",
        customerMessage: "My order has been delayed twice, this is unacceptable!",
      });
      expect(res.category).toBe("order_issue");
      expect(res.explanation).not.toMatch(/^escalated by ai$/i);
      expect(res.explanation.length).toBeGreaterThan(25);
    });

    it("replaces generic auto-escalated sentiment text with an actionable frustration note", () => {
      const res = normalizeEscalationDetails({
        reason: "Auto-escalated: negative sentiment detected",
        sentiment: "negative",
      });
      expect(res.category).toBe("customer_frustration");
      expect(res.explanation).not.toMatch(/^auto-escalated/i);
      expect(res.explanation.toLowerCase()).toContain("frustration");
    });

    it("truncates overly long explanations cleanly to <= 240 chars", () => {
      const longReason = "Customer reported an issue: " + "x".repeat(300);
      const res = normalizeEscalationDetails({ reason: longReason });
      expect(res.explanation.length).toBeLessThanOrEqual(240);
      expect(res.explanation.endsWith("...")).toBe(true);
    });
  });
});
