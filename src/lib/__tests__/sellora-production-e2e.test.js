import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Scenario F & Phase 11: Language, Franco-Arabic, Routing, Output Sanitizer ───
import {
  detectCustomerLanguage,
  inspectAiOutput,
  buildSecurityRefusal,
} from "../ai/security";
import { classifyDeterministically } from "../ai/router";
import { decodeFrancoMessage, expandSearchQueryWithFranco } from "../ai/franco";
import { buildOffTopicRefusal } from "../ai/agents";
import { extractCustomerMemoriesFromMessage } from "../ai/customer-memory";
import { classifyCommentDeterministic } from "../ai/comments";

// ─── Scenario D: Persistent Conversation State Machine ───
import {
  extractConversationState,
  computeNextConversationState,
  formatConversationStateForPrompt,
} from "../ai/conversation-state";

// ─── Scenario B & H: Authoritative Idempotent Customer Purchase Counter ───
import {
  isOrderCountable,
  computeCustomerOrderAggregates,
} from "../customers/order-stats";

// ─── Scenario A: Multi-Signal Product-to-Post Resolver ───
import { resolveProductForComment } from "../channels/comment-processor";

// ─── Scenario C: Electronic Payment Proof & Merchant Approval Pipeline ───
import {
  analyzeAndAttachPaymentProof,
  notifyCustomerOnPaymentDecision,
  maybeHandleChatPaymentProof,
  buildProofReceivedMessage,
  buildPaymentDecisionMessage,
} from "../payments/proof-handler";

// ─── Scenario B & E: Real AI Tools (Owner Rules + Store-Aware Info) ───
const mockSupabaseTableResponses = {
  stores: [
    {
      id: "st-1",
      name: "Luxe Cairo Store",
      slug: "luxe-cairo",
      description: "Luxury leather goods in Cairo",
      currency: "EGP",
      country: "Egypt",
      is_active: true,
    },
  ],
  accounts: {
    id: "acct-1",
    business_name: "Luxe Cairo",
    currency: "EGP",
    country: "Egypt",
    instapay_handle: "luxecairo@instapay",
    wallet_number: "01012345678",
    wallet_provider: "Vodafone Cash",
    settings: {
      cod_enabled: false,
      instapay_enabled: true,
      wallet_enabled: true,
      shipping_fee: 65,
      free_shipping_threshold: 1500,
    },
  },
};

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({
    from: (table) => {
      const chain = {
        select: () => chain,
        eq: () => chain,
        neq: () => chain,
        in: () => chain,
        not: () => chain,
        order: () => chain,
        limit: () => Promise.resolve({ data: Array.isArray(mockSupabaseTableResponses[table]) ? mockSupabaseTableResponses[table] : [] }),
        maybeSingle: () => Promise.resolve({ data: mockSupabaseTableResponses[table] || null }),
        single: () => Promise.resolve({ data: mockSupabaseTableResponses[table] || null }),
      };
      return chain;
    },
  })),
}));

import { createSalesTools } from "../ai/tools";

// ─── Scenario H: Security-Hardened API Routes ───
vi.mock("@/lib/auth-helper", () => ({
  getAuthUser: vi.fn(async () => null),
  getServiceRoleClient: vi.fn(() => null),
}));
vi.mock("@/lib/notifications", () => ({
  notify: vi.fn(async () => ({ success: true })),
}));

import { PATCH as abandonedCartPatch } from "../../app/api/abandoned-carts/[id]/route";
import { POST as abandonedCartDetectPost } from "../../app/api/abandoned-carts/detect/route";
import { POST as creativeStudioPost } from "../../app/api/creative-studio/generate/route";
import { GET as aiStatusGet } from "../../app/api/ai/status/route";
import { GET as shopifyConnectGet } from "../../app/api/integrations/shopify/connect/route";

describe("Sellora Full-System E2E — Scenarios A through H", () => {
  describe("Scenario F — Franco-Arabic, Egyptian Arabic, English & Language Switching", () => {
    it("accurately detects Franco-Arabic, Arabic, French, and English", () => {
      expect(detectCustomerLanguage("3ayz a3raf el se3r.")).toBe("franco");
      expect(detectCustomerLanguage("Feh menno colors tany?")).toBe("franco");
      expect(detectCustomerLanguage("Tab momken a7gez wa7ed?")).toBe("franco");
      expect(detectCustomerLanguage("El shipping be kam?")).toBe("franco");
      expect(detectCustomerLanguage("بكام الشنطة السوداء؟")).toBe("ar");
      expect(detectCustomerLanguage("Bonjour, combien coûte la livraison ?")).toBe("fr");
      expect(detectCustomerLanguage("Do you have size medium in black?")).toBe("en");
      // Normal product codes / tech tokens should NOT false-positive as Franco
      expect(detectCustomerLanguage("Is ORD-1042 available in 3D knit?")).toBe("en");
    });

    it("deterministically routes Franco sales, tracking, support, and human escalation", () => {
      expect(classifyDeterministically("3ayz a3raf el se3r")?.intent).toBe("sales");
      expect(classifyDeterministically("El shipping be kam?")?.intent).toBe("sales");
      expect(classifyDeterministically("el order feen?")?.intent).toBe("order_tracking");
      expect(classifyDeterministically("3ayz a3mel return lil order")?.intent).toBe("support");
      expect(classifyDeterministically("3ayz akalem 7ad men el team")?.intent).toBe("human_escalation");
      expect(classifyDeterministically("shokran")?.intent).toBe("general");
    });

    it("produces natural Franco refusals for off-topic and security injection", () => {
      const offTopic = buildOffTopicRefusal("Sellora Boutique", "3ayz a3raf 3asemet faransa");
      expect(offTopic).toMatch(/Sellora Boutique/);
      expect(offTopic).toMatch(/montagat|as3ar/i);

      const secRefusal = buildSecurityRefusal("Sellora Boutique", "3ayz a3raf el se3r");
      expect(secRefusal).toMatch(/Sellora Boutique/);
    });

    it("extracts customer size and color preferences from Franco messages", () => {
      const mems = extractCustomerMemoriesFromMessage("3ayz eswed w ma2asy M");
      const sizeMem = mems.find((m) => m.category === "preference_size");
      const colorMem = mems.find((m) => m.category === "preference_color");
      const langMem = mems.find((m) => m.category === "preference_language");
      expect(sizeMem?.memoryValue).toBe("M");
      expect(colorMem?.memoryValue).toBe("eswed");
      expect(langMem?.memoryValue).toBe("franco");
    });

    it("decodes real Egyptian Franco shopping messages accurately (gazma=shoes, zar2ah=blue, ma2asat=sizes) and cleans Cyrillic/Arabic glitches", () => {
      // Real transcript turns
      expect(classifyDeterministically("Hello kont 3ayez ashteri gazma men 3andoko")?.intent).toBe("sales");
      expect(classifyDeterministically("Tab kont 3ayez el zar2ah. Fih menha ma2asat?")?.intent).toBe("sales");
      expect(classifyDeterministically("Ahh 3ayez wa7da. Martin Magued 01282000932 El rehab new cairo Mafish instapay?")?.intent).toBe("sales");

      const decoded1 = decodeFrancoMessage("Hello kont 3ayez ashteri gazma men 3andoko");
      expect(decoded1.hasFrancoHints).toBe(true);
      expect(decoded1.searchTerms).toContain("shoes");

      const decoded2 = decodeFrancoMessage("Tab kont 3ayez el zar2ah. Fih menha ma2asat?");
      expect(decoded2.hasFrancoHints).toBe(true);
      expect(decoded2.searchTerms).toContain("blue");
      expect(decoded2.promptNote).toContain("COLOR BLUE, NOT jackets");
      expect(decoded2.promptNote).toContain("size / sizes");

      const expanded = expandSearchQueryWithFranco("gazma zar2a");
      expect(expanded).toContain("shoes");
      expect(expanded).toContain("blue");

      // Script glitch & broken Arabic sanitizer
      const glitchy = inspectAiOutput({
        text: "أهلاً بك! كيف يمكنني مساعدة نفسي؟ لو Ай، عايز اسمك ورقم تليفونك.",
        businessName: "Sellora",
        customerMessage: "Blue shoes fih?",
        toolResults: [],
      });
      expect(glitchy.text).not.toMatch(/[\u0400-\u04FF]/);
      expect(glitchy.text).not.toContain("مساعدة نفسي");
      expect(glitchy.text).toContain("مساعدتك");
      expect(glitchy.issues).toContain("script_glitch_cleaned");
    });
  });

  describe("Scenario A — Product-to-Post Recognition & Comment Classification", () => {
    it("classifies Franco, Arabic, and English product comments accurately", () => {
      expect(classifyCommentDeterministic("3ayz a3raf el se3r").category).toBe("price_inquiry");
      expect(classifyCommentDeterministic("b kam?").category).toBe("price_inquiry");
      expect(classifyCommentDeterministic("feh menno colors tany?").category).toBe("availability");
      expect(classifyCommentDeterministic("Tab momken a7gez wa7ed?").category).toBe("purchase_intent");
      expect(classifyCommentDeterministic("I want a refund right now").shouldEscalate).toBe(true);
    });

    it("resolves linked product via rule first, then metadata/caption, and returns null if ambiguous", async () => {
      const mockDb = {
        from: () => ({
          select: () => ({
            eq: () => ({
              eq: () => ({
                neq: () => ({
                  limit: async () => ({
                    data: [
                      { id: "p-1", name: "Black Leather Handbag", price: 1250, stock: 8, category: "Bags" },
                      { id: "p-2", name: "Classic Denim Jacket", price: 950, stock: 5, category: "Apparel" },
                    ],
                  }),
                }),
              }),
            }),
          }),
        }),
      };

      // 1. Explicit rule product wins immediately
      const fromRule = await resolveProductForComment(
        mockDb,
        "acct-1",
        { text: "How much?", metadata: {} },
        { products: { id: "p-1", name: "Black Leather Handbag", price: 1250, stock: 8 } }
      );
      expect(fromRule?.id).toBe("p-1");

      // 2. Post caption matches catalog product
      const fromCaption = await resolveProductForComment(
        mockDb,
        "acct-1",
        { text: "How much?", metadata: { post_caption: "New arrival: Black Leather Handbag in stock!" } },
        null
      );
      expect(fromCaption?.id).toBe("p-1");

      // 3. Unrelated/ambiguous post returns null (never invents a price!)
      const unknown = await resolveProductForComment(
        mockDb,
        "acct-1",
        { text: "How much?", metadata: { post_caption: "Summer collection drop soon!" } },
        null
      );
      expect(unknown).toBeNull();
    });
  });

  describe("Scenario D — Persistent Conversation State Machine (No Restarting Flows)", () => {
    it("continues smoothly from comment DM -> order collection -> confirmation without repeating price", () => {
      const initialState = extractConversationState(
        {
          id: "conv-1",
          status: "in_progress",
          tags: ["state:dm_sent", "comment_dm_sent"],
          metadata: {
            sales_state: {
              stage: "dm_sent",
              dm_sent: true,
              discussed_products: ["Black Leather Handbag"],
              quoted_prices: { "Black Leather Handbag": 1250 },
              preferred_language: "en",
            },
          },
        },
        [{ direction: "incoming", content: "My phone is 01012345678" }],
        []
      );

      expect(initialState.stage).toBe("dm_sent");
      expect(initialState.dm_sent).toBe(true);
      expect(initialState.collected_fields.phone).toBe("01012345678");

      const promptBlock = formatConversationStateForPrompt(initialState);
      expect(promptBlock).toContain("ALREADY SENT");
      expect(promptBlock).toContain("Black Leather Handbag (already quoted at 1250)");
      expect(promptBlock).toContain("01012345678");

      const nextState = computeNextConversationState({
        currentState: initialState,
        customerMessage: "Okay, I want one.",
        aiReply: "Great! Please share your full name and delivery address to complete the order.",
        toolResults: [],
        escalated: false,
        language: "en",
        catalogProducts: [{ name: "Black Leather Handbag", price: 1250 }],
      });
      expect(nextState.stage).toBe("order_info_collection");
      expect(nextState.dm_sent).toBe(true);

      // After confirmed COD create_order succeeds -> order_confirmed
      const confirmedState = computeNextConversationState({
        currentState: nextState,
        customerMessage: "Yes confirm",
        aiReply: "Your order #ORD-1001 is confirmed!",
        toolResults: [
          {
            toolName: "create_order",
            result: { success: true, order_id: "ord-1", order_number: "ORD-1001", payment_method: "cod", status: "confirmed" },
          },
        ],
        escalated: false,
        language: "en",
        catalogProducts: [],
      });
      expect(confirmedState.stage).toBe("order_confirmed");
      expect(confirmedState.active_order_id).toBe("ord-1");
    });

    it("transitions electronic payment orders to awaiting_payment (never order_confirmed prematurely)", () => {
      const state = computeNextConversationState({
        currentState: { stage: "awaiting_confirmation" },
        customerMessage: "Confirm via InstaPay",
        aiReply: "Please transfer to our InstaPay handle and send your receipt screenshot.",
        toolResults: [
          {
            toolName: "create_order",
            result: { success: true, order_id: "ord-2", order_number: "ORD-1002", payment_method: "instapay", status: "pending" },
          },
        ],
      });
      expect(state.stage).toBe("awaiting_payment");
    });
  });

  describe("Scenario B, C & H — Authoritative Idempotent Customer Purchase Counter", () => {
    it("counts ONLY confirmed/processing/shipped/delivered orders and ignores drafts, pending, cancelled, returned", () => {
      expect(isOrderCountable({ status: "draft" })).toBe(false);
      expect(isOrderCountable({ status: "pending" })).toBe(false);
      expect(isOrderCountable({ status: "cancelled" })).toBe(false);
      expect(isOrderCountable({ status: "returned" })).toBe(false);
      expect(isOrderCountable({ status: "confirmed" })).toBe(true);
      expect(isOrderCountable({ status: "processing" })).toBe(true);
      expect(isOrderCountable({ status: "shipped" })).toBe(true);
      expect(isOrderCountable({ status: "delivered" })).toBe(true);

      const orders = [
        { id: "1", status: "confirmed", total: 1250, created_at: "2026-12-01T10:00:00Z" },
        { id: "2", status: "delivered", total: 450, created_at: "2026-12-05T12:00:00Z" },
        { id: "3", status: "pending", total: 900, created_at: "2026-12-06T12:00:00Z" },
        { id: "4", status: "cancelled", total: 800, created_at: "2026-12-07T12:00:00Z" },
        { id: "5", status: "returned", total: 300, created_at: "2026-12-08T12:00:00Z" },
      ];

      // Idempotent: running twice produces identical authoritative totals
      const first = computeCustomerOrderAggregates(orders);
      const second = computeCustomerOrderAggregates(orders);
      expect(first).toEqual(second);
      expect(first.total_orders).toBe(2);
      expect(first.total_spent).toBe(1700);
      expect(first.is_returning).toBe(true);
      expect(first.last_order_at).toBe("2026-12-05T12:00:00Z");
    });
  });

  describe("Phase 11 & Scenario G — Strict Customer-Facing Output Sanitization", () => {
    it("strips plain-text tool announcements, raw JSON tool payloads, and stack traces", () => {
      const leaky = `Calling get_product_details for handbag.\n{"tool":"create_order","status":"success"}\nThe Black Leather Handbag is 1,250 EGP and available now!`;
      const res = inspectAiOutput({
        text: leaky,
        businessName: "Sellora Store",
        customerMessage: "How much?",
        toolResults: [],
      });
      expect(res.text).not.toMatch(/get_product_details|create_order|"tool"/i);
      expect(res.text).toContain("1,250 EGP");
      expect(res.issues).toContain("internal_tool_leak_stripped");
    });

    it("strips technical error traces and internal bracket tags", () => {
      const leaky = `TypeError: Cannot read properties of undefined\n    at executeTool (src/lib/ai/tools.js:42:11)\n[CREATE_ORDER: {"items":[]}]\nPlease let me know which size you prefer!`;
      const res = inspectAiOutput({
        text: leaky,
        businessName: "Sellora Store",
        customerMessage: "I want medium",
        toolResults: [],
      });
      expect(res.text).not.toMatch(/TypeError|executeTool|CREATE_ORDER/);
      expect(res.text).toContain("which size you prefer");
    });

    it("blocks fabricated order confirmation when create_order did not actually succeed", () => {
      const fabricated = "Your order #ORD-9999 has been confirmed! Thank you.";
      const res = inspectAiOutput({
        text: fabricated,
        businessName: "Sellora Store",
        customerMessage: "3ayz wa7ed",
        toolResults: [],
      });
      expect(res.safe).toBe(false);
      expect(res.issues).toContain("fabricated_order_confirmation_blocked");
      expect(res.text).not.toContain("ORD-9999");
    });
  });

  describe("Scenario C — InstaPay / Wallet Payment Proof Pipeline & Merchant Approval", () => {
    it("NEVER marks an order paid from OCR alone and flags duplicate transaction references", async () => {
      const updates = [];
      const mockDb = {
        from: (table) => {
          if (table === "orders") {
            return {
              select: () => ({
                eq: () => ({
                  neq: () => ({
                    not: () => ({
                      limit: async () => ({
                        data: [
                          {
                            id: "ord-prev",
                            order_number: "ORD-PREV1",
                            payment_ocr_result: { transaction_ref: "IP-998877" },
                          },
                        ],
                      }),
                    }),
                  }),
                }),
              }),
              update: (payload) => {
                updates.push(payload);
                return {
                  eq: () => ({
                    eq: async () => ({ error: null }),
                  }),
                };
              },
            };
          }
          return {
            select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) }),
            update: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }),
          };
        },
      };

      // 1. Fresh unique reference with exact matching amount -> STILL pending_verification (NEVER paid!)
      const fresh = await analyzeAndAttachPaymentProof({
        db: mockDb,
        accountId: "acct-1",
        order: { id: "ord-10", order_number: "ORD-1010", total: 1250, currency: "EGP" },
        imageUrl: "https://cdn.example.com/receipt-1.jpg",
        ocrRunner: async () => ({
          transaction_ref: "IP-NEW-111",
          amount: 1250,
          payment_method: "InstaPay",
          confidence: "high",
        }),
      });
      expect(fresh.payment_status).toBe("pending_verification");
      expect(fresh.requires_human_approval).toBe(true);
      expect(fresh.result.amount_match).toBe(true);
      expect(fresh.result.duplicate_reference_detected).toBe(false);
      expect(updates[0].payment_status).toBe("pending_verification");
      expect(updates[0].payment_verified_by_ocr).toBe(false);

      // 2. Reused reference -> flagged as duplicate_reference_flagged
      const dup = await analyzeAndAttachPaymentProof({
        db: mockDb,
        accountId: "acct-1",
        order: { id: "ord-11", order_number: "ORD-1011", total: 1250, currency: "EGP" },
        imageUrl: "https://cdn.example.com/receipt-2.jpg",
        ocrRunner: async () => ({
          transaction_ref: "IP-998877",
          amount: 1250,
          payment_method: "InstaPay",
          confidence: "high",
        }),
      });
      expect(dup.payment_status).toBe("pending_verification");
      expect(dup.result.duplicate_reference_detected).toBe(true);
      expect(dup.result.duplicate_order_number).toBe("ORD-PREV1");
      expect(dup.result.ocr_assessment).toBe("duplicate_reference_flagged");
    });

    it("notifies customer in their preferred language on merchant approve/reject and links chat screenshots", async () => {
      const sentMessages = [];
      const persistedStates = [];

      const mockDb = {
        from: (table) => {
          if (table === "customers") {
            return {
              select: () => ({
                eq: () => ({
                  eq: () => ({
                    maybeSingle: async () => ({
                      data: { id: "cust-1", platform_id: "ig-user-1", phone: null, channel: "instagram" },
                    }),
                  }),
                }),
              }),
            };
          }
          if (table === "conversations") {
            return {
              select: () => ({
                eq: () => ({
                  eq: () => ({
                    order: () => ({
                      limit: () => ({
                        maybeSingle: async () => ({
                          data: {
                            id: "conv-1",
                            channel: "instagram",
                            tags: ["state:payment_verification"],
                            metadata: { sales_state: { preferred_language: "franco", stage: "payment_verification" } },
                          },
                        }),
                      }),
                    }),
                    maybeSingle: async () => ({
                      data: {
                        id: "conv-1",
                        tags: ["state:payment_verification"],
                        metadata: { sales_state: { preferred_language: "franco" } },
                      },
                    }),
                  }),
                }),
              }),
              update: (payload) => {
                persistedStates.push(payload);
                return { eq: () => ({ eq: async () => ({ error: null }) }) };
              },
            };
          }
          if (table === "messages") {
            return {
              insert: (row) => {
                sentMessages.push(row);
                return { catch: () => {} };
              },
            };
          }
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  in: () => ({
                    in: () => ({
                      not: () => ({
                        order: () => ({
                          limit: async () => ({
                            data: [
                              {
                                id: "ord-20",
                                account_id: "acct-1",
                                order_number: "ORD-2020",
                                total: 800,
                                currency: "EGP",
                                status: "pending",
                                payment_method: "instapay",
                                payment_status: "awaiting_payment",
                              },
                            ],
                          }),
                        }),
                      }),
                    }),
                  }),
                }),
              }),
            }),
          };
        },
      };

      const deliveredLog = [];
      const approvalRes = await notifyCustomerOnPaymentDecision({
        db: mockDb,
        accountId: "acct-1",
        order: { id: "ord-20", order_number: "ORD-2020", customer_id: "cust-1", total: 800, currency: "EGP", channel: "instagram" },
        decision: "approve",
        deliverer: async (msg) => {
          deliveredLog.push(msg);
          return true;
        },
      });

      expect(approvalRes.notified).toBe(true);
      expect(approvalRes.delivered).toBe(true);
      expect(deliveredLog[0].text).toContain("ORD-2020");
      expect(deliveredLog[0].text).toMatch(/et2aked/i);
      expect(persistedStates.some((p) => p?.metadata?.sales_state?.stage === "order_confirmed")).toBe(true);

      // Localized helper checks
      expect(buildProofReceivedMessage("ORD-1", "ar")).toContain("تم استلام إثبات الدفع");
      expect(buildPaymentDecisionMessage("ORD-1", "reject", "en")).toContain("couldn't verify");
    });
  });

  describe("Scenario B & E — Owner Payment Rules & Store-Aware get_store_info Tool", () => {
    it("returns real active store URLs via get_store_info and blocks COD when merchant disabled cod_enabled", async () => {
      const tools = createSalesTools("acct-1", "cust-1", "conv-1");

      const storeInfo = await tools.get_store_info.execute({});
      expect(storeInfo.success).toBe(true);
      expect(storeInfo.has_store).toBe(true);
      expect(storeInfo.store.url).toMatch(/\/store\/luxe-cairo$/);

      // Attempting COD when cod_enabled === false MUST be rejected!
      const blockedCod = await tools.create_order.execute({
        items: [{ product_name: "Bag", quantity: 1 }],
        customer_name: "Sara",
        customer_phone: "01099887766",
        shipping_address: "Maadi, Cairo",
        payment_method: "cod",
        confirmed: true,
      });
      expect(blockedCod.success).toBe(false);
      expect(blockedCod.error).toMatch(/Cash on Delivery/i);
    });

    it("automatically links an inbound chat screenshot to an open InstaPay order via maybeHandleChatPaymentProof", async () => {
      const updates = [];
      const db = {
        from: (table) => {
          if (table === "orders") {
            return {
              select: () => ({
                eq: () => ({
                  eq: () => ({
                    in: () => ({
                      in: () => ({
                        not: () => ({
                          order: () => ({
                            limit: async () => ({
                              data: [
                                {
                                  id: "ord-30",
                                  account_id: "acct-1",
                                  order_number: "ORD-3030",
                                  total: 800,
                                  currency: "EGP",
                                  status: "pending",
                                  payment_method: "instapay",
                                  payment_status: "awaiting_payment",
                                },
                              ],
                            }),
                          }),
                        }),
                      }),
                    }),
                  }),
                  neq: () => ({
                    not: () => ({
                      limit: async () => ({ data: [] }),
                    }),
                  }),
                }),
              }),
              update: (payload) => {
                updates.push(payload);
                return { eq: () => ({ eq: async () => ({ error: null }) }) };
              },
            };
          }
          return {
            select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) }),
            update: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }),
            insert: () => ({ catch: () => {} }),
          };
        },
      };

      const chatProof = await maybeHandleChatPaymentProof({
        db,
        account: { id: "acct-1" },
        customer: { id: "cust-1" },
        conversation: { id: "conv-1", metadata: { sales_state: { preferred_language: "ar" } } },
        text: "اتفضل صورة التحويل",
        mediaUrls: ["https://cdn.example.com/instapay-3030.jpg"],
        channel: "whatsapp",
        senderId: "201012345678",
        ocrRunner: async () => ({ transaction_ref: "IP-3030", amount: 800, payment_method: "InstaPay", confidence: "high" }),
      });

      expect(chatProof.handled).toBe(true);
      expect(chatProof.orderNumber).toBe("ORD-3030");
      expect(chatProof.payment_status).toBe("pending_verification");
      expect(updates[0].payment_status).toBe("pending_verification");
      expect(updates[0].payment_verified_by_ocr).toBe(false);
    });
  });

  describe("Scenario H — Hardened API Route Authentication & Tenant Guards", () => {
    it("rejects unauthenticated access to abandoned carts, creative studio, AI status, and Shopify connect", async () => {
      const reqPatch = new Request("http://localhost:3000/api/abandoned-carts/cart-1", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "recovered", account_id: "victim-acct" }),
      });
      const resPatch = await abandonedCartPatch(reqPatch, { params: Promise.resolve({ id: "cart-1" }) });
      expect(resPatch.status).toBe(401);

      const reqDetect = new Request("http://localhost:3000/api/abandoned-carts/detect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ account_id: "victim-acct" }),
      });
      const resDetect = await abandonedCartDetectPost(reqDetect);
      expect(resDetect.status).toBe(401);

      const reqCreative = new Request("http://localhost:3000/api/creative-studio/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ productName: "Test Bag" }),
      });
      const resCreative = await creativeStudioPost(reqCreative);
      expect(resCreative.status).toBe(401);

      const reqStatus = new Request("http://localhost:3000/api/ai/status", { method: "GET" });
      const resStatus = await aiStatusGet(reqStatus);
      expect(resStatus.status).toBe(401);

      const reqShopify = new Request("http://localhost:3000/api/integrations/shopify/connect?shop=evil.com", {
        method: "GET",
      });
      const resShopify = await shopifyConnectGet(reqShopify);
      expect(resShopify.status).toBe(401);
    });
  });
});
