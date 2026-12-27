/**
 * Production-Grade Multi-Agent Tool Registry
 *
 * Security & Reliability Guarantees:
 *  - Every query is strictly scoped to the server-provided `accountId` (never trusted from LLM args).
 *  - Order lookup tools (`get_order_status`, `get_customer_orders`) strictly enforce
 *    `customer_id = customerId` so one customer can NEVER view another customer's orders.
 *  - `create_order` enforces:
 *      1. Explicit `confirmed: true` flag (refuses unconfirmed orders in code)
 *      2. Server-side product & variant price/stock validation (never trusts LLM totals)
 *      3. Duplicate-order idempotency protection (3-minute window for identical orders)
 *      4. Atomic conditional coupon usage increment
 *      5. Tenant-scoped stock decrement
 *  - Least-privilege per-agent toolsets:
 *      - Sales: Read catalog/coupons/orders + Write `create_order`
 *      - Support: Read policies/FAQs/orders/products + Write `record_support_issue`
 *      - Order Tracker: Strictly Read-Only (`get_customer_orders`, `get_order_status`, `search_faq`, `search_knowledge_base`)
 *  - Safe regex escaping (no ReDoS) and untrusted-data sanitization on retrieved content.
 */

import { tool } from "ai";
import { z } from "zod";
import { createClient } from "@supabase/supabase-js";
import { dispatchWebhook } from "@/lib/webhooks";
import { notify } from "@/lib/notifications";
import { sanitizeUntrustedData } from "./security";
import { expandSearchQueryWithFranco } from "./franco";
import { recomputeCustomerOrderStats } from "@/lib/customers/order-stats";
import { resolveShippingQuote } from "@/lib/commerce/shipping-zones";
import { evaluateCodRisk } from "@/lib/commerce/cod-risk";
import { fireMetaCapiPurchase } from "@/lib/marketing/meta-capi";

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

function escapeRegex(str) {
  return String(str || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function getAccountCurrency(accountId) {
  const { data } = await getSupabase()
    .from("accounts")
    .select("currency")
    .eq("id", accountId)
    .maybeSingle();
  return data?.currency || "EGP";
}

/**
 * Resolve variant pricing & stock safely from a product record.
 */
function resolveProductVariant(product, requestedVariant) {
  const variants = Array.isArray(product?.variants) ? product.variants : [];
  if (!requestedVariant) {
    return {
      ok: true,
      unitPrice: Number(product.price) || 0,
      availableStock: Number(product.stock) || 0,
      matchedVariant: null,
      requiresVariantSelection: variants.length > 0 && variants.some((v) => (v.stock ?? 0) > 0),
    };
  }

  const reqLower = String(requestedVariant).trim().toLowerCase();
  const matched = variants.find(
    (v) => String(v?.name || "").trim().toLowerCase() === reqLower
  );

  if (!matched) {
    return {
      ok: false,
      error: `Variant "${requestedVariant}" is not available for ${product.name}. Available options: ${variants.map((v) => v.name).join(", ") || "none"}.`,
    };
  }

  return {
    ok: true,
    unitPrice: matched.price !== undefined && matched.price !== null ? Number(matched.price) : Number(product.price) || 0,
    availableStock: matched.stock !== undefined && matched.stock !== null ? Number(matched.stock) : Number(product.stock) || 0,
    matchedVariant: matched.name,
    requiresVariantSelection: false,
  };
}

// ═════════════════════════════════════════════════════════════════════════════
// SHARED READ-ONLY TOOL BUILDERS (Tenant-Isolated, Zero Duplication)
// ═════════════════════════════════════════════════════════════════════════════

function buildSearchProductsTool(accountId) {
  return tool({
    description:
      "READ-ONLY: Search the store's active inventory for products by name or category.",
    inputSchema: z.object({
      query: z.string().optional().describe("Search term, product name, or category"),
      search_query: z.string().optional().describe("Alternative search query parameter"),
    }),
    execute: async ({ query, search_query }) => {
      if (!accountId) return { success: false, error: "Merchant context missing" };
      const finalQuery = (query || search_query || "").trim();

      let dbQuery = getSupabase()
        .from("products")
        .select("id, name, description, price, stock, category, variants")
        .eq("account_id", accountId)
        .eq("status", "active")
        .neq("hidden_from_ai", true)
        .gt("stock", 0)
        .limit(10);

      if (finalQuery) {
        dbQuery = dbQuery.ilike("name", `%${finalQuery}%`);
      }

      let { data, error } = await dbQuery;
      if (error) return { success: false, error: "Failed to search products" };

      // Franco-Arabic fallback: if direct name match returned empty, expand Egyptian Franco terms
      // (e.g., "gazma zar2a" -> ["shoe", "shoes", "blue"]) and match against catalog
      if ((!data || data.length === 0) && finalQuery) {
        const expandedTerms = expandSearchQueryWithFranco(finalQuery);
        if (expandedTerms.length > 0) {
          const { data: allActive } = await getSupabase()
            .from("products")
            .select("id, name, description, price, stock, category, variants")
            .eq("account_id", accountId)
            .eq("status", "active")
            .neq("hidden_from_ai", true)
            .gt("stock", 0)
            .limit(40);
          data = (allActive || [])
            .filter((p) => {
              const hay = `${p.name || ""} ${p.category || ""} ${p.description || ""} ${(p.variants || []).map((v) => v.name).join(" ")}`.toLowerCase();
              return expandedTerms.some((t) => hay.includes(t));
            })
            .slice(0, 10);
        }
      }

      if (!data || data.length === 0) {
        return { success: true, message: "No active in-stock products found matching that query.", products: [] };
      }

      const currency = await getAccountCurrency(accountId);
      return {
        success: true,
        currency,
        products: data.map((p) => ({
          id: p.id,
          name: sanitizeUntrustedData(p.name, 100),
          description: sanitizeUntrustedData(p.description, 200),
          price: p.price,
          stock: p.stock,
          category: sanitizeUntrustedData(p.category, 60),
          variants: p.variants || [],
        })),
      };
    },
  });
}

function buildRecommendProductsTool(accountId) {
  return tool({
    description:
      "READ-ONLY: Recommend in-stock store products matching customer needs, preferences, colors, sizes, or categories.",
    inputSchema: z.object({
      query: z.string().min(1).describe("Customer's need, preference, or keywords"),
    }),
    execute: async ({ query }) => {
      if (!accountId) return { success: false, error: "Merchant context missing" };
      const searchTerms = expandSearchQueryWithFranco(query);
      if (searchTerms.length === 0) {
        return { success: false, error: "Please describe what the customer is looking for" };
      }

      const { data: products, error } = await getSupabase()
        .from("products")
        .select("id, name, description, price, stock, category, variants")
        .eq("account_id", accountId)
        .eq("status", "active")
        .neq("hidden_from_ai", true)
        .gt("stock", 0);

      if (error) return { success: false, error: "Failed to search products" };
      if (!products || products.length === 0) {
        return { success: true, message: "No products available at the moment.", products: [] };
      }

      const scored = products.map((product) => {
        let score = 0;
        const nameLower = (product.name || "").toLowerCase();
        const descLower = (product.description || "").toLowerCase();
        const catLower = (product.category || "").toLowerCase();
        const variantText = (product.variants || []).map((v) => v.name).join(" ").toLowerCase();
        const allText = `${nameLower} ${descLower} ${catLower} ${variantText}`;

        for (const term of searchTerms) {
          if (nameLower.includes(term)) score += 10;
          if (catLower.includes(term)) score += 8;
          if (variantText.includes(term)) score += 7;
          if (descLower.includes(term)) score += 5;
          if (allText.includes(term)) score += 2;
        }
        if (product.stock > 0) score += 3;
        return { ...product, score };
      });

      const recommendations = scored
        .filter((p) => p.score > 3)
        .sort((a, b) => b.score - a.score)
        .slice(0, 5);

      const currency = await getAccountCurrency(accountId);
      const format = (list) =>
        list.map(({ score: _s, ...p }) => ({
          id: p.id,
          name: sanitizeUntrustedData(p.name, 100),
          description: sanitizeUntrustedData(p.description, 200),
          price: p.price,
          stock: p.stock,
          category: sanitizeUntrustedData(p.category, 60),
          variants: p.variants || [],
        }));

      if (recommendations.length === 0) {
        return {
          success: true,
          currency,
          query,
          message: `No exact match found for "${query}". Here are available in-stock store items.`,
          products: format(products.slice(0, 5)),
        };
      }

      return { success: true, currency, query, products: format(recommendations) };
    },
  });
}

function buildSearchFaqTool(accountId) {
  return tool({
    description:
      "READ-ONLY: Search the store's FAQ knowledge base for verified answers about shipping, returns, hours, and policies.",
    inputSchema: z.object({
      query: z.string().min(1).describe("Topic or question to search in the store's FAQs"),
    }),
    execute: async ({ query }) => {
      if (!accountId) return { success: false, error: "Merchant context missing" };
      const searchTerms = String(query || "").toLowerCase().split(/\s+/).filter(Boolean);
      if (searchTerms.length === 0) return { success: false, error: "Query is required" };

      const { data: faqs, error } = await getSupabase()
        .from("faqs")
        .select("id, question, answer, category")
        .eq("account_id", accountId)
        .eq("is_active", true);

      if (error) return { success: false, error: "Failed to search FAQs" };
      if (!faqs || faqs.length === 0) {
        return {
          success: true,
          found: false,
          message: "No FAQ entries are configured for this store. Do not invent store policies.",
        };
      }

      const scored = faqs.map((faq) => {
        let score = 0;
        const qLower = (faq.question || "").toLowerCase();
        const aLower = (faq.answer || "").toLowerCase();
        const cLower = (faq.category || "").toLowerCase();
        const allText = `${qLower} ${aLower} ${cLower}`;

        for (const term of searchTerms) {
          if (qLower.includes(term)) score += 10;
          if (cLower.includes(term)) score += 8;
          if (aLower.includes(term)) score += 5;
          if (allText.includes(term)) score += 2;
        }
        return { ...faq, score };
      });

      const matches = scored
        .filter((f) => f.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 3);

      if (matches.length === 0) {
        return {
          success: true,
          found: false,
          message: "No matching FAQ found in store records. Do not invent store policies; offer to check with the store team if needed.",
        };
      }

      return {
        success: true,
        found: true,
        faqs: matches.map((m) => ({
          id: m.id,
          category: sanitizeUntrustedData(m.category, 60),
          question: sanitizeUntrustedData(m.question, 160),
          answer: sanitizeUntrustedData(m.answer, 400),
        })),
      };
    },
  });
}

function buildSearchKnowledgeBaseTool(accountId) {
  return tool({
    description:
      "READ-ONLY: Search the store's uploaded knowledge base documents for policies, size guides, care instructions, or shipping details.",
    inputSchema: z.object({
      query: z.string().min(1).describe("Topic or question to search for"),
    }),
    execute: async ({ query }) => {
      if (!accountId) return { success: false, error: "Merchant context missing" };
      try {
        const { data: docs, error } = await getSupabase()
          .from("knowledge_documents")
          .select("id, title, chunks")
          .eq("account_id", accountId)
          .eq("is_active", true);

        if (error) return { success: false, error: "Failed to search knowledge base" };
        if (!docs || docs.length === 0) {
          return { success: true, found: false, results: [], message: "No knowledge base documents available." };
        }

        const queryTerms = String(query || "")
          .toLowerCase()
          .split(/\s+/)
          .filter((t) => t.length > 2)
          .slice(0, 12);

        const scored = [];
        for (const doc of docs) {
          const chunks = Array.isArray(doc.chunks) ? doc.chunks : [];
          for (const chunk of chunks) {
            const chunkLower = String(chunk || "").toLowerCase();
            let score = 0;
            for (const term of queryTerms) {
              const safeRegex = new RegExp(escapeRegex(term), "g");
              const matches = (chunkLower.match(safeRegex) || []).length;
              score += matches;
            }
            if (score > 0) {
              scored.push({
                source: sanitizeUntrustedData(doc.title, 100),
                content: sanitizeUntrustedData(chunk, 500),
                score,
              });
            }
          }
        }

        scored.sort((a, b) => b.score - a.score);
        const top = scored.slice(0, 3);

        if (top.length === 0) {
          return { success: true, found: false, results: [], message: "No matching documents found." };
        }

        return {
          success: true,
          found: true,
          results: top.map(({ source, content }) => ({ source, content })),
        };
      } catch (err) {
        return { success: false, error: err.message };
      }
    },
  });
}

function buildValidateCouponTool(accountId) {
  return tool({
    description:
      "READ-ONLY: Validate a coupon code against the backend database (active status, dates, usage limit, minimum order value) and compute the discount.",
    inputSchema: z.object({
      code: z.string().min(1).describe("The exact coupon code provided by the customer (e.g. 'SAVE10')"),
      order_total: z.coerce.number().min(0).optional().describe("Current server-calculated subtotal"),
    }),
    execute: async ({ code, order_total }) => {
      if (!accountId) return { success: false, error: "Merchant context missing" };
      const normalizedCode = String(code || "").trim().toUpperCase();
      if (!normalizedCode) {
        return { success: false, valid: false, error: "Coupon code is required" };
      }

      const now = new Date();
      const { data: coupon, error } = await getSupabase()
        .from("coupons")
        .select("*")
        .eq("account_id", accountId)
        .eq("code", normalizedCode)
        .maybeSingle();

      if (error || !coupon) {
        return {
          success: true,
          valid: false,
          error: "Invalid coupon code. This code does not exist for this store.",
        };
      }

      if (!coupon.is_active) {
        return { success: true, valid: false, error: "This coupon is no longer active." };
      }
      if (coupon.starts_at && new Date(coupon.starts_at) > now) {
        return { success: true, valid: false, error: "This coupon is not active yet." };
      }
      if (coupon.expires_at && new Date(coupon.expires_at) < now) {
        return { success: true, valid: false, error: "This coupon has expired." };
      }
      if (coupon.max_uses !== null && coupon.used_count >= coupon.max_uses) {
        return { success: true, valid: false, error: "This coupon has reached its usage limit." };
      }

      const currency = await getAccountCurrency(accountId);
      const minOrder = Number(coupon.min_order_value) || 0;
      const total = Number(order_total) || 0;

      if (order_total !== undefined && minOrder > 0 && total < minOrder) {
        return {
          success: true,
          valid: false,
          error: `Minimum order value is ${minOrder} ${currency}. Current subtotal is ${total} ${currency}.`,
        };
      }

      let discountAmount = 0;
      if (coupon.type === "percentage") {
        discountAmount = Math.min(total * (Number(coupon.value) / 100), total);
      } else if (coupon.type === "fixed") {
        discountAmount = total > 0 ? Math.min(Number(coupon.value), total) : Number(coupon.value);
      }

      return {
        success: true,
        valid: true,
        discount_amount: Number(discountAmount.toFixed(2)),
        currency,
        coupon: {
          code: coupon.code,
          type: coupon.type,
          value: coupon.value,
          min_order_value: minOrder,
          applies_to: coupon.applies_to,
        },
        message:
          coupon.type === "percentage"
            ? `${coupon.value}% discount valid! Saves ${discountAmount.toFixed(2)} ${currency}.`
            : coupon.type === "fixed"
            ? `${coupon.value} ${currency} discount valid!`
            : "Free shipping coupon is valid!",
      };
    },
  });
}

function buildGetCustomerOrdersTool(accountId, customerId) {
  return tool({
    description:
      "READ-ONLY: Retrieve the authenticated customer's own recent orders (strictly scoped to this customer and merchant).",
    inputSchema: z.object({}),
    execute: async () => {
      if (!accountId || !customerId) {
        return {
          success: false,
          error: "Customer identity could not be verified. Cannot retrieve order records.",
        };
      }

      const { data, error } = await getSupabase()
        .from("orders")
        .select(
          "order_number, status, payment_status, total, currency, tracking_number, carrier, created_at, items"
        )
        .eq("account_id", accountId)
        .eq("customer_id", customerId)
        .order("created_at", { ascending: false })
        .limit(5);

      if (error) return { success: false, error: "Failed to fetch customer orders" };
      if (!data || data.length === 0) {
        return { success: true, orders: [], message: "No orders found for your account." };
      }

      return {
        success: true,
        orders: data.map((o) => ({
          order_number: o.order_number,
          status: o.status,
          payment_status: o.payment_status || "unpaid",
          total: o.total,
          currency: o.currency || "EGP",
          tracking_number: o.tracking_number || null,
          carrier: o.carrier || null,
          tracking_available: Boolean(o.tracking_number),
          created_at: o.created_at,
          items: o.items || [],
        })),
      };
    },
  });
}

function buildGetOrderStatusTool(accountId, customerId) {
  return tool({
    description:
      "READ-ONLY: Check the status and tracking info of a specific order owned by THIS verified customer. Never returns orders belonging to other customers.",
    inputSchema: z.object({
      orderNumber: z.string().optional().describe("Order number (e.g. 'ORD-001016')"),
      order_number: z.string().optional().describe("Alternative order number parameter"),
    }),
    execute: async ({ orderNumber, order_number }) => {
      // SECURITY: Must verify BOTH merchant tenant AND customer ownership
      if (!accountId || !customerId) {
        return {
          success: false,
          error: "Customer identity could not be verified. Cannot look up order details.",
        };
      }

      const finalOrderNumber = String(orderNumber || order_number || "").toUpperCase().trim();
      if (!finalOrderNumber) {
        return { success: false, error: "Order number is required." };
      }

      const selectCols =
        "order_number, status, total, currency, created_at, tracking_number, carrier, payment_status, items";

      let { data, error } = await getSupabase()
        .from("orders")
        .select(selectCols)
        .eq("account_id", accountId)
        .eq("customer_id", customerId)
        .eq("order_number", finalOrderNumber)
        .maybeSingle();

      if (error || !data) {
        const fallbackRes = await getSupabase()
          .from("orders")
          .select(selectCols)
          .eq("account_id", accountId)
          .eq("customer_id", customerId)
          .ilike("order_number", finalOrderNumber)
          .maybeSingle();
        data = fallbackRes?.data || null;
      }

      if (!data) {
        return {
          success: false,
          error: `Order '${finalOrderNumber}' was not found under your account. Please double-check the order number.`,
        };
      }

      return {
        success: true,
        order: {
          order_number: data.order_number,
          status: data.status,
          payment_status: data.payment_status || "unpaid",
          total: data.total,
          currency: data.currency || "EGP",
          created_at: data.created_at,
          tracking_number: data.tracking_number || null,
          carrier: data.carrier || null,
          tracking_available: Boolean(data.tracking_number),
          tracking_note: data.tracking_number
            ? `Tracking #${data.tracking_number}${data.carrier ? ` via ${data.carrier}` : ""}`
            : "Tracking number has not been assigned yet.",
          items: data.items || [],
        },
      };
    },
  });
}

function buildGetStoreInfoTool(accountId) {
  return tool({
    description:
      "READ-ONLY: Retrieve the business's real generated online store URL, store name, description, and active product count. Call this whenever a customer asks for the website, store link, or where to browse all products.",
    inputSchema: z.object({}),
    execute: async () => {
      if (!accountId) return { success: false, error: "Merchant context missing" };
      const supabase = getSupabase();
      const [{ data: stores }, { data: account }] = await Promise.all([
        supabase
          .from("stores")
          .select("id, name, slug, description, currency, country, is_active")
          .eq("account_id", accountId)
          .eq("is_active", true)
          .order("created_at", { ascending: true })
          .limit(3),
        supabase
          .from("accounts")
          .select("business_name, currency, country")
          .eq("id", accountId)
          .maybeSingle(),
      ]);

      const appUrl = (process.env.NEXT_PUBLIC_APP_URL || "https://www.sellorachat.com").replace(/\/$/, "");
      const activeStores = (stores || []).filter((s) => s.slug);
      if (activeStores.length === 0) {
        return {
          success: true,
          has_store: false,
          business_name: account?.business_name || "our store",
          message: "No public online store URL has been published yet. Do NOT invent a URL — help the customer browse products directly in chat.",
        };
      }

      const primary = activeStores[0];
      return {
        success: true,
        has_store: true,
        store: {
          id: primary.id,
          name: sanitizeUntrustedData(primary.name, 100),
          slug: primary.slug,
          url: `${appUrl}/store/${primary.slug}`,
          description: sanitizeUntrustedData(primary.description || "", 260),
          currency: primary.currency || account?.currency || "EGP",
          country: primary.country || account?.country || "Egypt",
        },
        stores: activeStores.map((s) => ({
          id: s.id,
          name: sanitizeUntrustedData(s.name, 100),
          url: `${appUrl}/store/${s.slug}`,
        })),
      };
    },
  });
}

// ═════════════════════════════════════════════════════════════════════════════
// 1. SALES AGENT TOOLS (Read + Confirmed Order Creation Write)
// ═════════════════════════════════════════════════════════════════════════════

export const createSalesTools = (accountId, customerId, conversationId = null) => {
  return {
    search_products: buildSearchProductsTool(accountId),
    recommend_products: buildRecommendProductsTool(accountId),
    search_faq: buildSearchFaqTool(accountId),
    validate_coupon: buildValidateCouponTool(accountId),
    get_customer_orders: buildGetCustomerOrdersTool(accountId, customerId),
    get_order_status: buildGetOrderStatusTool(accountId, customerId),
    get_store_info: buildGetStoreInfoTool(accountId),

    personalized_recommendations: tool({
      description:
        "READ-ONLY: Get personalized product recommendations for this customer based on their past purchases.",
      inputSchema: z.object({
        current_product_id: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(10).optional(),
      }),
      execute: async ({ current_product_id, limit = 3 }) => {
        if (!accountId || !customerId) {
          return { success: false, error: "No customer context available for recommendations" };
        }
        try {
          const supabase = getSupabase();
          const [{ data: customerOrders }, { data: allProducts }] = await Promise.all([
            supabase
              .from("orders")
              .select("items")
              .eq("customer_id", customerId)
              .eq("account_id", accountId)
              .order("created_at", { ascending: false })
              .limit(10),
            supabase
              .from("products")
              .select("id, name, description, price, stock, category, variants")
              .eq("account_id", accountId)
              .eq("status", "active")
              .neq("hidden_from_ai", true)
              .gt("stock", 0),
          ]);

          if (!allProducts || allProducts.length === 0) {
            return { success: true, recommendations: [], message: "No products available" };
          }

          const purchasedIds = new Set();
          for (const order of customerOrders || []) {
            for (const item of order.items || []) {
              if (item.product_id) purchasedIds.add(item.product_id);
            }
          }

          const purchasedCategories = new Set();
          for (const pid of purchasedIds) {
            const p = allProducts.find((x) => x.id === pid);
            if (p?.category) purchasedCategories.add(p.category);
          }

          const currentProd = current_product_id
            ? allProducts.find((p) => p.id === current_product_id)
            : null;

          const scored = allProducts
            .filter((p) => p.id !== current_product_id)
            .map((p) => {
              let score = p.stock > 0 ? 2 : 0;
              let reason = "Popular product";
              if (purchasedCategories.has(p.category) && !purchasedIds.has(p.id)) {
                score += 6;
                reason = "Similar to your previous purchases";
              }
              if (currentProd && p.category === currentProd.category) {
                score += 4;
                reason = "Complements what you're viewing";
              }
              return { ...p, score, reason };
            })
            .sort((a, b) => b.score - a.score)
            .slice(0, limit)
            .map(({ score: _s, ...p }) => ({
              id: p.id,
              name: sanitizeUntrustedData(p.name, 100),
              price: p.price,
              stock: p.stock,
              category: sanitizeUntrustedData(p.category, 60),
              variants: p.variants || [],
              reason: p.reason,
            }));

          const currency = await getAccountCurrency(accountId);
          return { success: true, currency, recommendations: scored };
        } catch (err) {
          console.error("[Tools] personalized_recommendations error:", err.message);
          return { success: false, error: "Failed to get recommendations" };
        }
      },
    }),

    check_stock: tool({
      description: "READ-ONLY: Check exact live stock and variant availability for a product.",
      inputSchema: z.object({
        productId: z.string().optional(),
        product_id: z.string().optional(),
        name: z.string().optional(),
        product_name: z.string().optional(),
      }),
      execute: async ({ productId, product_id, name, product_name }) => {
        if (!accountId) return { success: false, error: "Merchant context missing" };
        const finalId = productId || product_id;
        const finalName = name || product_name;

        let dbQuery = getSupabase()
          .from("products")
          .select("id, name, price, stock, variants")
          .eq("account_id", accountId)
          .eq("status", "active");

        if (finalId) dbQuery = dbQuery.eq("id", finalId);
        else if (finalName) dbQuery = dbQuery.ilike("name", `%${finalName}%`).limit(1);
        else return { success: false, error: "Either productId or product name is required" };

        const { data, error } = await dbQuery;
        if (error || !data || data.length === 0) {
          return { success: false, error: "Product not found in this store" };
        }

        const product = Array.isArray(data) ? data[0] : data;
        const result = {
          success: true,
          productId: product.id,
          product: sanitizeUntrustedData(product.name, 100),
          price: product.price,
          in_stock: product.stock > 0,
          stock_quantity: product.stock,
        };
        if (Array.isArray(product.variants) && product.variants.length > 0) {
          result.variants = product.variants.map((v) => ({
            name: sanitizeUntrustedData(v.name, 60),
            price: v.price ?? product.price,
            in_stock: (v.stock ?? 0) > 0,
            stock_quantity: v.stock ?? 0,
          }));
        }
        return result;
      },
    }),

    calculate_cart_total: tool({
      description:
        "READ-ONLY: Server-side cart total calculation with live stock validation, variant pricing, and optional coupon preview. Always call this before asking the customer to confirm an order.",
      inputSchema: z.object({
        items: z.array(
          z.object({
            productId: z.string().optional(),
            product_id: z.string().optional(),
            quantity: z.coerce.number().int().min(1).max(100),
            variant: z.string().optional().describe("Selected variant name (e.g. 'Black / M')"),
          })
        ).min(1),
        coupon_code: z.string().optional().describe("Optional coupon code to preview discount"),
      }),
      execute: async ({ items, coupon_code }) => {
        if (!accountId) return { success: false, error: "Merchant context missing" };
        let subtotal = 0;
        const lineItems = [];
        const issues = [];

        for (const item of items) {
          const finalId = item.productId || item.product_id;
          if (!finalId) continue;

          const { data } = await getSupabase()
            .from("products")
            .select("id, name, price, stock, variants, status")
            .eq("id", finalId)
            .eq("account_id", accountId)
            .maybeSingle();

          if (!data || data.status !== "active") {
            issues.push(`Product ID ${finalId} was not found or is unavailable.`);
            continue;
          }

          const variantRes = resolveProductVariant(data, item.variant);
          if (!variantRes.ok) {
            issues.push(variantRes.error);
            continue;
          }
          if (variantRes.availableStock < item.quantity) {
            issues.push(
              `Insufficient stock for ${data.name}${variantRes.matchedVariant ? ` (${variantRes.matchedVariant})` : ""}: requested ${item.quantity}, only ${variantRes.availableStock} available.`
            );
            continue;
          }

          const lineTotal = variantRes.unitPrice * item.quantity;
          subtotal += lineTotal;
          lineItems.push({
            product_id: data.id,
            name: sanitizeUntrustedData(data.name, 100),
            variant: variantRes.matchedVariant,
            price: variantRes.unitPrice,
            quantity: item.quantity,
            subtotal: Number(lineTotal.toFixed(2)),
            available_stock: variantRes.availableStock,
            requires_variant_selection: variantRes.requiresVariantSelection,
          });
        }

        const currency = await getAccountCurrency(accountId);
        let discountAmount = 0;
        let couponNote = null;

        if (coupon_code && subtotal > 0) {
          const { data: coupon } = await getSupabase()
            .from("coupons")
            .select("*")
            .eq("account_id", accountId)
            .eq("code", coupon_code.trim().toUpperCase())
            .maybeSingle();

          const now = new Date();
          if (
            coupon &&
            coupon.is_active &&
            (!coupon.starts_at || new Date(coupon.starts_at) <= now) &&
            (!coupon.expires_at || new Date(coupon.expires_at) >= now) &&
            (coupon.max_uses === null || coupon.used_count < coupon.max_uses) &&
            (!coupon.min_order_value || subtotal >= Number(coupon.min_order_value))
          ) {
            if (coupon.type === "percentage") {
              discountAmount = Math.min(subtotal * (Number(coupon.value) / 100), subtotal);
            } else if (coupon.type === "fixed") {
              discountAmount = Math.min(Number(coupon.value), subtotal);
            }
            couponNote = `Coupon ${coupon.code} valid (-${discountAmount.toFixed(2)} ${currency})`;
          } else {
            issues.push(`Coupon "${coupon_code}" is invalid or ineligible for this subtotal.`);
          }
        }

        const total = Math.max(0, subtotal - discountAmount);
        return {
          success: issues.length === 0 && lineItems.length > 0,
          subtotal: Number(subtotal.toFixed(2)),
          discount_amount: Number(discountAmount.toFixed(2)),
          total: Number(total.toFixed(2)),
          currency,
          coupon_note: couponNote,
          items: lineItems,
          issues,
        };
      },
    }),

    list_active_coupons: tool({
      description: "READ-ONLY: List all active, non-expired store coupons.",
      inputSchema: z.object({}),
      execute: async () => {
        if (!accountId) return { success: false, error: "Merchant context missing" };
        const now = new Date().toISOString();

        const { data: coupons, error } = await getSupabase()
          .from("coupons")
          .select("code, type, value, min_order_value, applies_to, starts_at, expires_at, max_uses, used_count")
          .eq("account_id", accountId)
          .eq("is_active", true)
          .lte("starts_at", now)
          .or(`expires_at.is.null,expires_at.gte.${now}`);

        if (error) return { success: false, error: "Failed to fetch coupons" };
        const available = (coupons || []).filter((c) => c.max_uses === null || c.used_count < c.max_uses);
        if (available.length === 0) {
          return { success: true, coupons: [], message: "No active coupons available right now." };
        }

        const currency = await getAccountCurrency(accountId);
        return {
          success: true,
          currency,
          coupons: available.map((c) => ({
            code: c.code,
            type: c.type,
            value: c.value,
            min_order_value: Number(c.min_order_value) || 0,
          })),
        };
      },
    }),

    // ─── WRITE TOOL: Order Creation (Requires explicit confirmation + idempotency) ───
    create_order: tool({
      description:
        "WRITE OPERATION: Create a real order in the database. ONLY call this AFTER presenting a complete order summary (items, variants, quantities, server-calculated total, delivery address, payment method) and receiving EXPLICIT confirmation from the customer. You MUST pass confirmed: true.",
      inputSchema: z.object({
        confirmed: z
          .boolean()
          .describe("MUST be true ONLY after the customer explicitly confirmed the final order summary."),
        items: z
          .array(
            z.object({
              productId: z.string().optional(),
              product_id: z.string().optional(),
              quantity: z.coerce.number().int().min(1).max(100),
              variant: z.string().optional().describe("Variant name if applicable (e.g. 'Black / L')"),
            })
          )
          .min(1),
        shippingAddress: z.string().optional(),
        shipping_address: z.string().optional(),
        paymentMethod: z.enum(["cod", "vodafone_cash", "instapay"]).optional(),
        payment_method: z.enum(["cod", "vodafone_cash", "instapay"]).optional(),
        customerName: z.string().optional(),
        customer_name: z.string().optional(),
        customerPhone: z.string().optional(),
        customer_phone: z.string().optional(),
        coupon_code: z.string().optional(),
      }),
      execute: async ({
        confirmed,
        items,
        shippingAddress,
        shipping_address,
        paymentMethod,
        payment_method,
        customerName,
        customer_name,
        customerPhone,
        customer_phone,
        coupon_code,
      }) => {
        if (!accountId || !customerId) {
          return { success: false, error: "Verified merchant and customer context required to create an order." };
        }

        // CODE-LEVEL CONFIRMATION GATE: Never create an order without explicit confirmation
        if (confirmed !== true) {
          return {
            success: false,
            requires_confirmation: true,
            error:
              "Order NOT created. Present the complete order summary (items, variants, total, address, payment method) and get explicit customer confirmation before calling create_order with confirmed: true.",
          };
        }

        const finalShippingAddress = String(shippingAddress || shipping_address || "").trim();
        if (!finalShippingAddress || finalShippingAddress.length < 5) {
          return {
            success: false,
            error: "A valid delivery/shipping address is required before creating an order.",
          };
        }

        const finalPaymentMethod = paymentMethod || payment_method || "cod";
        const supabase = getSupabase();

        // 0. Enforce Business Owner Payment Rules (Phase 5.4 & Phase 9)
        const { data: merchantAcct } = await supabase
          .from("accounts")
          .select("*")
          .eq("id", accountId)
          .maybeSingle();
        const acctSettings =
          merchantAcct?.settings && typeof merchantAcct.settings === "object" ? merchantAcct.settings : {};
        const codAllowed = merchantAcct?.cod_enabled !== false && acctSettings.cod_enabled !== false;
        if (finalPaymentMethod === "cod" && !codAllowed) {
          return {
            success: false,
            error: "Cash on Delivery (COD) is disabled by this store. Please ask the customer to choose an enabled payment method.",
          };
        }
        const instapayHandle = merchantAcct?.instapay_handle || acctSettings.instapay_handle || null;
        const walletNumber = merchantAcct?.wallet_number || acctSettings.wallet_number || null;
        if (finalPaymentMethod === "instapay" && (merchantAcct?.instapay_enabled === false || acctSettings.instapay_enabled === false)) {
          return {
            success: false,
            error: "InstaPay is disabled by this store. Please offer an enabled payment method instead.",
          };
        }
        if (finalPaymentMethod === "vodafone_cash" && (merchantAcct?.wallet_enabled === false || acctSettings.wallet_enabled === false)) {
          return {
            success: false,
            error: "Mobile wallet payment is disabled by this store. Please offer an enabled payment method instead.",
          };
        }
        const autoConfirmCod =
          merchantAcct?.ai_auto_confirm_cod !== false && acctSettings.ai_auto_confirm_cod !== false;
        const shippingFeeCfg = Number(merchantAcct?.shipping_fee ?? acctSettings.shipping_fee ?? 0) || 0;
        const freeShipThreshold =
          Number(merchantAcct?.free_shipping_threshold ?? acctSettings.free_shipping_threshold ?? 0) || 0;

        // 1. Server-side price, variant & stock validation (NEVER trust LLM prices)
        let subtotal = 0;
        const dbItems = [];

        for (const item of items) {
          const finalId = item.productId || item.product_id;
          if (!finalId) continue;

          const { data } = await supabase
            .from("products")
            .select("id, name, price, stock, variants, category, status")
            .eq("id", finalId)
            .eq("account_id", accountId)
            .maybeSingle();

          if (!data || data.status !== "active") {
            return { success: false, error: `Product ${finalId} is unavailable in this store.` };
          }

          const variantRes = resolveProductVariant(data, item.variant);
          if (!variantRes.ok) {
            return { success: false, error: variantRes.error };
          }
          if (variantRes.requiresVariantSelection) {
            return {
              success: false,
              error: `Please ask the customer which variant/size/color they want for ${data.name} before placing the order.`,
            };
          }
          if (variantRes.availableStock < item.quantity) {
            return {
              success: false,
              error: `Insufficient stock for ${data.name}${variantRes.matchedVariant ? ` (${variantRes.matchedVariant})` : ""}. Only ${variantRes.availableStock} available.`,
            };
          }

          subtotal += variantRes.unitPrice * item.quantity;
          dbItems.push({
            product_id: data.id,
            name: data.name,
            variant: variantRes.matchedVariant,
            price: variantRes.unitPrice,
            qty: item.quantity,
            category: data.category,
          });
        }

        if (dbItems.length === 0) {
          return { success: false, error: "No valid items to order." };
        }

        // 2. Idempotency / Duplicate-Order Protection (3-minute window for identical AI order)
        const itemSignature = dbItems
          .map((i) => `${i.product_id}:${i.variant || ""}:${i.qty}`)
          .sort()
          .join("|");

        try {
          const threeMinAgo = new Date(Date.now() - 3 * 60 * 1000).toISOString();
          const { data: recentOrders } = await supabase
            .from("orders")
            .select("id, order_number, items, total, payment_method, status")
            .eq("account_id", accountId)
            .eq("customer_id", customerId)
            .eq("source", "ai_agent")
            .gte("created_at", threeMinAgo)
            .order("created_at", { ascending: false })
            .limit(5);

          for (const existing of recentOrders || []) {
            const existingSig = (existing.items || [])
              .map((i) => `${i.product_id}:${i.variant || ""}:${i.qty}`)
              .sort()
              .join("|");
            if (existingSig === itemSignature && existing.payment_method === finalPaymentMethod) {
              const currency = await getAccountCurrency(accountId);
              return {
                success: true,
                duplicate_prevented: true,
                order_id: existing.id,
                order_number: existing.order_number,
                total: existing.total,
                currency,
                payment_method: existing.payment_method,
                message: `Order #${existing.order_number} was already placed just now for these exact items (duplicate prevented).`,
              };
            }
          }
        } catch (dupErr) {
          console.warn("[create_order] Idempotency check warning:", dupErr.message);
        }

        // 3. Server-side coupon validation & atomic usage increment
        let discountAmount = 0;
        let couponId = null;
        let total = subtotal;
        const currency = await getAccountCurrency(accountId);
        const normalizedCoupon = coupon_code ? coupon_code.trim().toUpperCase() : null;

        if (normalizedCoupon) {
          const { data: coupon } = await supabase
            .from("coupons")
            .select("*")
            .eq("account_id", accountId)
            .eq("code", normalizedCoupon)
            .maybeSingle();

          const now = new Date();
          if (
            coupon &&
            coupon.is_active &&
            (!coupon.starts_at || new Date(coupon.starts_at) <= now) &&
            (!coupon.expires_at || new Date(coupon.expires_at) >= now) &&
            (coupon.max_uses === null || coupon.used_count < coupon.max_uses) &&
            (!coupon.min_order_value || total >= Number(coupon.min_order_value))
          ) {
            if (coupon.type === "percentage") {
              discountAmount = Math.min(total * (Number(coupon.value) / 100), total);
            } else if (coupon.type === "fixed") {
              discountAmount = Math.min(Number(coupon.value), total);
            }

            let couponClaimed = true;
            if (coupon.max_uses === null) {
              await supabase
                .from("coupons")
                .update({ used_count: coupon.used_count + 1 })
                .eq("id", coupon.id)
                .eq("account_id", accountId);
            } else {
              const { data: updated } = await supabase
                .from("coupons")
                .update({ used_count: coupon.used_count + 1 })
                .eq("id", coupon.id)
                .eq("account_id", accountId)
                .eq("used_count", coupon.used_count)
                .select("id");
              if (!updated || updated.length === 0) couponClaimed = false;
            }

            if (couponClaimed) {
              total = Math.max(0, total - discountAmount);
              couponId = coupon.id;
            } else {
              discountAmount = 0;
            }
          }
        }

        // 4. Insert Order (selecting BOTH id and order_number)
        // COD with explicit customer confirmation + merchant auto_confirm_cod -> "confirmed"
        // Electronic payments (InstaPay / Vodafone Cash) -> "pending" + payment_status "awaiting_payment"
        // (NEVER marked paid automatically until verified/approved!)
        const isElectronicPayment = ["instapay", "vodafone_cash", "bank_transfer"].includes(finalPaymentMethod);
        const shippingQuote = resolveShippingQuote({
          address: finalShippingAddress,
          subtotal: total,
          settings: {
            ...acctSettings,
            shipping_fee: shippingFeeCfg,
            free_shipping_threshold: freeShipThreshold,
          },
          fallbackFee: shippingFeeCfg,
        });
        const appliedShippingFee = shippingQuote.shippingFee;
        const finalTotalWithShipping = Number((total + appliedShippingFee).toFixed(2));

        // 4a. COD Fake-Order Shield (Risk Scoring & Blacklist Enforcement)
        let codRisk = { score: 0, level: "low", reasons: [], codBlocked: false };
        if (!isElectronicPayment) {
          try {
            const [{ data: custRow }, { data: priorOrders }] = await Promise.all([
              supabase
                .from("customers")
                .select("id, phone, is_blacklisted, blacklist_reason")
                .eq("id", customerId)
                .eq("account_id", accountId)
                .maybeSingle(),
              supabase
                .from("orders")
                .select("status")
                .eq("account_id", accountId)
                .eq("customer_id", customerId)
                .limit(50),
            ]);
            codRisk = evaluateCodRisk({
              customer: custRow,
              priorOrders: priorOrders || [],
              orderTotal: finalTotalWithShipping,
              shippingAddress: finalShippingAddress,
              customerPhone: customerPhone || customer_phone || custRow?.phone || "",
              settings: acctSettings,
            });
            if (codRisk.codBlocked) {
              return {
                success: false,
                cod_blocked: true,
                risk_level: codRisk.level,
                risk_reasons: codRisk.reasons,
                error:
                  "Cash on Delivery is unavailable for this order (prepayment required). Please politely ask the customer to pay via InstaPay or Mobile Wallet instead.",
              };
            }
          } catch (riskErr) {
            console.warn("[create_order] COD risk evaluation warning:", riskErr?.message);
          }
        }

        const initialOrderStatus = !isElectronicPayment && autoConfirmCod ? "confirmed" : "pending";
        const initialPaymentStatus = isElectronicPayment ? "awaiting_payment" : "pending";

        const baseOrderPayload = {
          account_id: accountId,
          customer_id: customerId,
          items: dbItems,
          subtotal: Number(subtotal.toFixed(2)),
          shipping_cost: Number(appliedShippingFee.toFixed(2)),
          total: finalTotalWithShipping,
          coupon_id: couponId,
          coupon_code: couponId ? normalizedCoupon : null,
          discount_amount: Number(discountAmount.toFixed(2)),
          status: initialOrderStatus,
          payment_method: finalPaymentMethod,
          payment_status: initialPaymentStatus,
          shipping_address: finalShippingAddress,
          source: "ai_agent",
        };

        let { data: order, error } = await supabase
          .from("orders")
          .insert({
            ...baseOrderPayload,
            cod_risk_score: codRisk.score,
            cod_risk_level: codRisk.level,
            cod_risk_reasons: codRisk.reasons,
            shipping_zone: shippingQuote.zoneLabel || null,
          })
          .select("id, order_number")
          .single();

        // Backward-compatible fallback if migration 088 columns aren't applied yet
        if (error && /column|schema cache/i.test(error.message || "")) {
          const fallbackRes = await supabase
            .from("orders")
            .insert(baseOrderPayload)
            .select("id, order_number")
            .single();
          order = fallbackRes.data;
          error = fallbackRes.error;
        }

        if (error || !order) {
          console.error("[create_order] DB insert failed:", error?.message);
          return { success: false, error: "Failed to create order in database. No order was placed." };
        }

        // Fire server-side Meta CAPI Purchase event for confirmed DM orders (best-effort)
        if (initialOrderStatus === "confirmed") {
          fireMetaCapiPurchase({
            db: supabase,
            accountId,
            order: {
              id: order.id,
              order_number: order.order_number,
              customer_id: customerId,
              items: dbItems,
              total: finalTotalWithShipping,
              currency,
              customer_phone: customerPhone || customer_phone || null,
            },
            actionSource: "chat",
          }).catch(() => {});
        }

        // 5. Decrement stock (tenant-scoped)
        for (const item of dbItems) {
          try {
            const { error: rpcErr } = await supabase.rpc("decrement_stock", {
              p_id: item.product_id,
              qty: item.qty,
            });
            if (rpcErr) throw rpcErr;
          } catch {
            const { data: prod } = await supabase
              .from("products")
              .select("stock")
              .eq("id", item.product_id)
              .eq("account_id", accountId)
              .maybeSingle();
            if (prod) {
              await supabase
                .from("products")
                .update({ stock: Math.max(0, prod.stock - item.qty) })
                .eq("id", item.product_id)
                .eq("account_id", accountId);
            }
          }
        }

        const result = {
          success: true,
          order_id: order.id,
          order_number: order.order_number,
          status: initialOrderStatus,
          payment_status: initialPaymentStatus,
          subtotal: Number(subtotal.toFixed(2)),
          discount_amount: Number(discountAmount.toFixed(2)),
          shipping_fee: appliedShippingFee,
          total: finalTotalWithShipping,
          currency,
          payment_method: finalPaymentMethod,
          message:
            initialOrderStatus === "confirmed"
              ? `Order #${order.order_number} confirmed! Total: ${finalTotalWithShipping.toFixed(2)} ${currency}.`
              : `Order #${order.order_number} created and awaiting payment verification. Total: ${finalTotalWithShipping.toFixed(2)} ${currency}.`,
        };

        // Attach configured merchant instructions & Sellora checkout link for InstaPay / Vodafone Cash
        if (isElectronicPayment && order.id) {
          const appUrl = (process.env.NEXT_PUBLIC_APP_URL || "https://www.sellorachat.com").replace(/\/$/, "");
          const checkoutUrl = `${appUrl}/checkout/${order.id}`;
          result.payment_link = checkoutUrl;
          result.payment_instructions =
            finalPaymentMethod === "instapay"
              ? instapayHandle
                ? `Transfer ${finalTotalWithShipping.toFixed(2)} ${currency} to InstaPay account: ${instapayHandle}, then send your payment screenshot here or upload it at ${checkoutUrl} for verification.`
                : `Complete your InstaPay transfer and upload your payment screenshot at ${checkoutUrl} for merchant verification.`
              : walletNumber
                ? `Transfer ${finalTotalWithShipping.toFixed(2)} ${currency} to wallet: ${walletNumber}, then send your payment screenshot here or upload it at ${checkoutUrl} for verification.`
                : `Complete your wallet transfer and upload your payment screenshot at ${checkoutUrl} for merchant verification.`;
          await supabase
            .from("orders")
            .update({ payment_link: checkoutUrl })
            .eq("id", order.id)
            .eq("account_id", accountId);
        }

        // 6. Authoritative, idempotent customer order stats recompute (counts ONLY confirmed+ orders)
        let resolvedCustomerName = String(customerName || customer_name || "").trim();
        const resolvedCustomerPhone = String(customerPhone || customer_phone || "").trim();
        try {
          const { data: custRow } = await supabase
            .from("customers")
            .select("id, name, phone, address")
            .eq("id", customerId)
            .eq("account_id", accountId)
            .maybeSingle();

          if (custRow) {
            if (!resolvedCustomerName && custRow.name) resolvedCustomerName = custRow.name;
            const extraContact = {};
            if (resolvedCustomerPhone && !custRow.phone) extraContact.phone = resolvedCustomerPhone;
            if (finalShippingAddress && !custRow.address) extraContact.address = finalShippingAddress;
            if (resolvedCustomerName && (!custRow.name || custRow.name === "Customer" || custRow.name.startsWith("User "))) {
              extraContact.name = resolvedCustomerName;
            }
            await recomputeCustomerOrderStats(supabase, accountId, customerId, extraContact);
          }
        } catch (custErr) {
          console.warn("[create_order] Failed to recompute customer order stats:", custErr?.message);
        }

        // 7. Automatically flag the conversation with new_order tag so merchants spot it immediately in Inbox
        if (conversationId) {
          try {
            const { data: convRow } = await supabase
              .from("conversations")
              .select("id, tags, status")
              .eq("id", conversationId)
              .eq("account_id", accountId)
              .maybeSingle();

            if (convRow) {
              const nextTags = Array.from(
                new Set([
                  ...(Array.isArray(convRow.tags) ? convRow.tags : []),
                  "new_order",
                  `order:${order.order_number}`,
                ])
              );
              const convUpdates = { tags: nextTags };
              if (convRow.status === "new") convUpdates.status = "in_progress";
              await supabase
                .from("conversations")
                .update(convUpdates)
                .eq("id", conversationId)
                .eq("account_id", accountId);
            }
          } catch (convErr) {
            console.warn("[create_order] Failed to flag conversation:", convErr?.message);
          }
        }

        // 8. Automatically notify the merchant about the new AI order
        try {
          const itemSummary = dbItems.map((i) => `${i.qty}x ${i.name}`).join(", ");
          notify({
            accountId,
            type: "new_order",
            title: `New Order #${order.order_number}`,
            message: `${resolvedCustomerName || "Customer"} ordered ${itemSummary} (${total.toFixed(2)} ${currency}, ${finalPaymentMethod.toUpperCase()}).`,
            link: "/dashboard/orders",
            metadata: {
              order_id: order.id,
              order_number: order.order_number,
              customer_id: customerId,
              conversation_id: conversationId,
              total: Number(total.toFixed(2)),
              currency,
            },
          }).catch(() => {});
        } catch {
          // Non-blocking
        }

        dispatchWebhook(accountId, "order.created", {
          orderId: order.id,
          orderNumber: order.order_number,
          items: dbItems,
          subtotal: result.subtotal,
          total: result.total,
          currency,
          couponCode: couponId ? normalizedCoupon : null,
          discountAmount: result.discount_amount,
          customerId,
          status: "pending",
          source: "ai_agent",
          payment_link: result.payment_link || null,
        }).catch((err) => console.error("[ORDER] Webhook dispatch failed:", err.message));

        return result;
      },
    }),
  };
};

// ═════════════════════════════════════════════════════════════════════════════
// 2. CUSTOMER SUPPORT AGENT TOOLS (Read + Complaint Logging — NO Order Creation)
// ═════════════════════════════════════════════════════════════════════════════

export const createSupportTools = (accountId, customerId, conversationId = null) => {
  return {
    search_knowledge_base: buildSearchKnowledgeBaseTool(accountId),
    search_faq: buildSearchFaqTool(accountId),
    get_customer_orders: buildGetCustomerOrdersTool(accountId, customerId),
    get_order_status: buildGetOrderStatusTool(accountId, customerId),
    search_products: buildSearchProductsTool(accountId),
    get_store_info: buildGetStoreInfoTool(accountId),

    record_support_issue: tool({
      description:
        "WRITE OPERATION: Log a structured customer complaint or support case (category, order number, resolution status) for merchant tracking.",
      inputSchema: z.object({
        category: z.enum([
          "damaged_item",
          "wrong_item",
          "delivery_delay",
          "refund_return",
          "billing_issue",
          "general_complaint",
        ]),
        summary: z.string().min(3).max(400),
        order_number: z.string().optional(),
        resolution_status: z.enum(["open", "resolved", "escalated"]).default("open"),
      }),
      execute: async ({ category, summary, order_number, resolution_status }) => {
        if (!accountId) return { success: false, error: "Merchant context missing" };
        if (!conversationId) {
          return {
            success: true,
            recorded: false,
            category,
            resolution_status,
            note: "Recorded in session context (no conversation ID bound).",
          };
        }

        try {
          const { error } = await getSupabase().from("conversation_events").insert({
            conversation_id: conversationId,
            account_id: accountId,
            event_type: "support_issue_recorded",
            metadata: {
              category,
              summary: sanitizeUntrustedData(summary, 400),
              order_number: order_number || null,
              customer_id: customerId || null,
              resolution_status,
            },
          });

          if (error) {
            return { success: false, error: "Failed to persist support issue record." };
          }
          return {
            success: true,
            recorded: true,
            category,
            resolution_status,
          };
        } catch (err) {
          return { success: false, error: err.message };
        }
      },
    }),
  };
};

// ═════════════════════════════════════════════════════════════════════════════
// 3. ORDER TRACKING AGENT TOOLS (Strictly Read-Only, Least Privilege)
// ═════════════════════════════════════════════════════════════════════════════

export const createOrderTrackerTools = (accountId, customerId) => {
  return {
    get_customer_orders: buildGetCustomerOrdersTool(accountId, customerId),
    get_order_status: buildGetOrderStatusTool(accountId, customerId),
    search_faq: buildSearchFaqTool(accountId),
    search_knowledge_base: buildSearchKnowledgeBaseTool(accountId),
  };
};
