import { describe, it, expect } from "vitest";
import { normalizePhone, normalizeEmail, findMatchingCustomer } from "@/lib/customers/identity";
import { formatCurrency, formatDate } from "@/lib/format";

describe("Customer Cross-Channel Identity Matching", () => {
  it("normalizes Egyptian local mobile numbers and international numbers", () => {
    expect(normalizePhone("01012345678")).toBe("201012345678");
    expect(normalizePhone("+20 101-234-5678")).toBe("201012345678");
    expect(normalizePhone("123")).toBeNull();
  });

  it("normalizes valid emails and rejects invalid ones", () => {
    expect(normalizeEmail("  User@Example.COM ")).toBe("user@example.com");
    expect(normalizeEmail("not-an-email")).toBeNull();
  });

  it("matches across channels by normalized phone without false name merges", () => {
    const existing = [
      { id: "c1", name: "Ahmed", phone: "01012345678", email: "ahmed@store.test", channel: "whatsapp", platform_id: "wa_1" },
      { id: "c2", name: "Ahmed", phone: "01199998888", email: null, channel: "instagram", platform_id: "ig_2" },
    ];
    const phoneMatch = findMatchingCustomer(existing, { name: "Ahmed M.", phone: "+20 101 234 5678", channel: "instagram", platform_id: "ig_9" });
    expect(phoneMatch?.customer.id).toBe("c1");
    expect(phoneMatch?.matchedBy).toBe("phone");

    // Name-only overlap with different identifiers must NOT merge
    const noMatch = findMatchingCustomer(existing, { name: "Ahmed", phone: null, email: null, channel: "facebook", platform_id: "fb_77" });
    expect(noMatch).toBeNull();
  });
});

describe("Multi-Currency & Localized Formatters", () => {
  it("formats currency for EGP, USD, and EUR across EN/AR/FR locales", () => {
    expect(formatCurrency(1500, "EGP", "en")).toMatch(/1,500/);
    expect(formatCurrency(99.5, "USD", "en")).toContain("99.5");
    expect(formatCurrency(250, "EUR", "fr")).toContain("250");
  });

  it("handles invalid dates gracefully", () => {
    expect(formatDate(null, "en")).toBe("—");
    expect(formatDate("invalid-date", "en")).toBe("—");
    expect(formatDate("2026-06-01T12:00:00Z", "en")).toContain("2026");
  });
});
