import { describe, it, expect, vi } from "vitest";

import {
  detectEgyptShippingZone,
  resolveShippingQuote,
  formatShippingZonesForPrompt,
} from "../commerce/shipping-zones";
import { evaluateCodRisk } from "../commerce/cod-risk";
import { generateOrdersCsv, buildPrintableInvoiceHtml } from "../commerce/order-export";
import {
  buildMetaCapiPurchasePayload,
  normalizeEgyptPhoneForCapi,
} from "../marketing/meta-capi";

vi.mock("@/lib/auth-helper", () => ({
  getAuthUser: vi.fn(async () => null),
}));

import { computeProfitabilityMetrics } from "../profitability";
import {
  GET as profitabilityGet,
  POST as profitabilityPost,
} from "../../app/api/profitability/route";
import { POST as blacklistPost } from "../../app/api/customers/blacklist/route";

describe("Egypt Commerce Growth Suite (Priority 1 — 5 Pillars)", () => {
  describe("Pillar 1 — Egyptian Governorate Shipping Zones", () => {
    const settings = {
      shipping_fee: 70,
      free_shipping_threshold: 1500,
      shipping_zones: {
        cairo_giza: 55,
        alexandria: 75,
        delta_canal: 85,
        upper_redsea: 110,
      },
    };

    it("detects Cairo/Giza, Alexandria, Delta, and Upper Egypt across English, Arabic & Franco", () => {
      expect(detectEgyptShippingZone("El rehab gate 5 new cairo")?.key).toBe("cairo_giza");
      expect(detectEgyptShippingZone("التجمع الخامس - القاهرة الجديدة")?.key).toBe("cairo_giza");
      expect(detectEgyptShippingZone("سموحة الإسكندرية")?.key).toBe("alexandria");
      expect(detectEgyptShippingZone("Mansoura University St")?.key).toBe("delta_canal");
      expect(detectEgyptShippingZone("أسيوط شارع الجمهورية")?.key).toBe("upper_redsea");
    });

    it("applies exact zone fees and honors free shipping threshold", () => {
      const cairoQuote = resolveShippingQuote({ address: "El rehab new cairo", subtotal: 800, settings });
      expect(cairoQuote.shippingFee).toBe(55);
      expect(cairoQuote.zoneKey).toBe("cairo_giza");
      expect(cairoQuote.isFreeShipping).toBe(false);

      const upperQuote = resolveShippingQuote({ address: "Luxor West Bank", subtotal: 800, settings });
      expect(upperQuote.shippingFee).toBe(110);
      expect(upperQuote.zoneKey).toBe("upper_redsea");

      const freeQuote = resolveShippingQuote({ address: "Luxor West Bank", subtotal: 1600, settings });
      expect(freeQuote.shippingFee).toBe(0);
      expect(freeQuote.isFreeShipping).toBe(true);

      const promptSummary = formatShippingZonesForPrompt(settings, "EGP");
      expect(promptSummary).toContain("Cairo & Giza");
      expect(promptSummary).toContain("110 EGP");
      expect(promptSummary).toContain("1500 EGP");
    });
  });

  describe("Pillar 2 — COD Fake-Order Shield & Blacklist", () => {
    it("blocks COD immediately for blacklisted customers or phone numbers", () => {
      const res = evaluateCodRisk({
        customer: { is_blacklisted: true, blacklist_reason: "Refused 3 COD shipments" },
        orderTotal: 350,
        shippingAddress: "Nasr City, Cairo",
      });
      expect(res.score).toBe(100);
      expect(res.level).toBe("high");
      expect(res.codBlocked).toBe(true);
      expect(res.recommendedPayment).toBe("prepaid_required");
    });

    it("flags serial returners as high risk and enforces prepayment when block_cod_for_high_risk is enabled", () => {
      const res = evaluateCodRisk({
        customer: { is_blacklisted: false },
        priorOrders: [{ status: "cancelled" }, { status: "returned" }],
        orderTotal: 900,
        shippingAddress: "Maadi, Cairo",
        settings: { block_cod_for_high_risk: true },
      });
      expect(res.level).toBe("high");
      expect(res.codBlocked).toBe(true);
      expect(res.reasons.join(" ")).toMatch(/2 previous cancelled or returned/i);
    });

    it("gives low risk to loyal delivered customers", () => {
      const res = evaluateCodRisk({
        customer: { is_blacklisted: false, phone: "01012345678" },
        priorOrders: [{ status: "delivered" }, { status: "delivered" }],
        orderTotal: 1200,
        shippingAddress: "14 Road 9, Maadi, Cairo",
        settings: { block_cod_for_high_risk: true },
      });
      expect(res.level).toBe("low");
      expect(res.codBlocked).toBe(false);
    });
  });

  describe("Pillar 3 — Merchant Profitability, COGS & Expense Ledger", () => {
    it("computes accurate Gross Revenue, COGS, Expenses, True Net Profit, Margins & Return Rate", () => {
      const metrics = computeProfitabilityMetrics({
        products: [
          { id: "p-shoes", name: "Shoes", cost_price: 150 },
          { id: "p-bag", name: "Black Leather Bag", cost_price: 200 },
        ],
        orders: [
          {
            id: "o1",
            status: "delivered",
            total: 700,
            shipping_cost: 50,
            items: [{ product_id: "p-shoes", name: "Shoes", quantity: 2, price: 350 }],
          },
          {
            id: "o2",
            status: "confirmed",
            total: 450,
            shipping_cost: 0,
            items: [{ product_id: "p-bag", name: "Black Leather Bag", qty: 1, price: 450 }],
          },
          {
            id: "o3",
            status: "returned",
            total: 350,
            items: [{ product_id: "p-shoes", name: "Shoes", qty: 1, price: 350 }],
          },
          {
            id: "o4",
            status: "pending",
            total: 999,
            items: [],
          },
        ],
        expenses: [
          { category: "ads", amount: 250 },
          { category: "packaging", amount: 50 },
        ],
      });

      // Revenue = 700 + 450 = 1150 (ignores pending & returned)
      // COGS = (2 * 150) + (1 * 200) = 500
      // Gross Profit = 650 | Expenses = 300 | True Net Profit = 350
      expect(metrics.grossRevenue).toBe(1150);
      expect(metrics.totalCogs).toBe(500);
      expect(metrics.grossProfit).toBe(650);
      expect(metrics.totalExpenses).toBe(300);
      expect(metrics.netProfit).toBe(350);
      expect(metrics.countableOrdersCount).toBe(2);
      expect(metrics.cancelledReturnedCount).toBe(1);
      expect(metrics.lostOrderRevenue).toBe(350);
      expect(metrics.expensesByCategory.ads).toBe(250);
      expect(metrics.productBreakdown[0].name).toBe("Shoes");
    });

    it("rejects unauthenticated requests to /api/profitability and /api/customers/blacklist with 401", async () => {
      const r1 = await profitabilityGet(new Request("http://localhost:3000/api/profitability"));
      expect(r1.status).toBe(401);

      const r2 = await profitabilityPost(
        new Request("http://localhost:3000/api/profitability", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: "Ads", amount: 100 }),
        })
      );
      expect(r2.status).toBe(401);

      const r3 = await blacklistPost(
        new Request("http://localhost:3000/api/customers/blacklist", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ customerId: "c1", is_blacklisted: true }),
        })
      );
      expect(r3.status).toBe(401);
    });
  });

  describe("Pillar 4 — Server-Side Meta Conversions API (CAPI) for DM Orders", () => {
    it("normalizes Egyptian phones, SHA-256 hashes all PII, and builds deduplicated chat Purchase payload", () => {
      expect(normalizeEgyptPhoneForCapi("01282000932")).toBe("201282000932");
      expect(normalizeEgyptPhoneForCapi("+20 101-234-5678")).toBe("201012345678");

      const payload = buildMetaCapiPurchasePayload({
        order: {
          id: "ord-77",
          order_number: "ORD-77",
          total: 350,
          currency: "EGP",
          items: [{ product_id: "p1", name: "Shoes", qty: 1, price: 350 }],
        },
        customer: { id: "cust-77", name: "Martin Magued", phone: "01282000932", email: "test@example.com" },
        actionSource: "chat",
      });

      const ev = payload.data[0];
      expect(ev.event_name).toBe("Purchase");
      expect(ev.action_source).toBe("chat");
      expect(ev.event_id).toBe("sellora_order_ord-77");
      expect(ev.custom_data.value).toBe(350);
      expect(ev.custom_data.currency).toBe("EGP");
      // Raw PII must NEVER appear in the payload
      const serialized = JSON.stringify(payload);
      expect(serialized).not.toContain("01282000932");
      expect(serialized).not.toContain("test@example.com");
      expect(ev.user_data.ph[0]).toMatch(/^[a-f0-9]{64}$/);
      expect(ev.user_data.em[0]).toMatch(/^[a-f0-9]{64}$/);
    });
  });

  describe("Pillar 5 — Courier CSV Exports (Bosta/Mylerz) & Printable Invoices", () => {
    const sampleOrders = [
      {
        id: "o1",
        order_number: "ORD-101",
        created_at: "2026-12-27T10:00:00Z",
        total: 410,
        shipping_cost: 60,
        currency: "EGP",
        status: "confirmed",
        payment_method: "cod",
        payment_status: "pending",
        channel: "instagram",
        shipping_address: "El rehab new cairo",
        notes: "=HYPERLINK(\"http://evil\")",
        customer: { name: "أحمد محمد", phone: "01012345678" },
        items: [{ name: "Shoes", variant: "Blue", qty: 1, price: 350 }],
      },
      {
        id: "o2",
        order_number: "ORD-102",
        created_at: "2026-12-27T10:05:00Z",
        total: 500,
        currency: "EGP",
        status: "confirmed",
        payment_method: "instapay",
        payment_status: "paid",
        channel: "whatsapp",
        shipping_address: "Smouha, Alexandria",
        customer: { name: "Sara <script>alert(1)</script>", phone: "01199887766" },
        items: [{ name: "Silk Bag", qty: 1, price: 500 }],
      },
    ];

    it("generates UTF-8 BOM Bosta and Mylerz CSVs with formula-injection protection and 0 COD for paid orders", () => {
      const bosta = generateOrdersCsv(sampleOrders, "bosta");
      expect(bosta.startsWith("\uFEFF")).toBe(true);
      expect(bosta).toContain("Receiver Full Name");
      expect(bosta).toContain("Cairo & Giza");
      expect(bosta).toContain("Alexandria");
      // Formula injection neutralized with leading apostrophe
      expect(bosta).toContain("'=HYPERLINK");

      const mylerz = generateOrdersCsv(sampleOrders, "mylerz");
      expect(mylerz).toContain(",COD,");
      expect(mylerz).toContain(",0,PP,");
    });

    it("generates XSS-safe printable HTML invoices for single or bulk orders", () => {
      const html = buildPrintableInvoiceHtml(sampleOrders, { business_name: "Sellora Boutique" });
      expect(html).toContain("Sellora Boutique");
      expect(html).toContain("COD COLLECT: 410 EGP");
      expect(html).toContain("PREPAID / PAID");
      expect(html).not.toContain("<script>alert(1)</script>");
      expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    });
  });
});
