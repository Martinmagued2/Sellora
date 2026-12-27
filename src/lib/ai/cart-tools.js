/**
 * AI Cart Tools
 *
 * Tools the AI agent uses to manage multi-item carts during chat conversations.
 * These supplement createSalesTools — they should be merged into the agent's
 * toolset when the plan supports agent_tools (Pro+).
 *
 * Flow:
 *   1. AI calls get_or_create_cart → returns cart_id
 *   2. AI calls add_to_cart for each product the customer wants
 *   3. AI calls get_cart to show the customer their cart + total
 *   4. Customer confirms → AI calls checkout_cart → order is created
 *
 * These tools are gated by plan_limits.agent_tools.
 */

import { tool } from "ai";
import { z } from "zod";
import { createClient } from "@supabase/supabase-js";
import { upsertCustomerMemory, retrieveRelevantCustomerMemories } from "./customer-memory";
import { recomputeCustomerOrderStats } from "@/lib/customers/order-stats";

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

function recomputeTotals(items, discount = 0) {
  const subtotal = items.reduce((sum, i) => sum + Number(i.price) * i.qty, 0);
  const total = Math.max(0, subtotal - discount);
  return { subtotal, discount, total };
}

const calculateCartTotals = recomputeTotals;

async function getOrCreateCart(accountId, customerId, conversationId) {
  const supabase = getSupabase();
  let cart = null;
  if (conversationId) {
    const { data } = await supabase
      .from("carts")
      .select("*")
      .eq("account_id", accountId)
      .eq("conversation_id", conversationId)
      .eq("status", "open")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    cart = data;
  }
  if (!cart && customerId) {
    const { data } = await supabase
      .from("carts")
      .select("*")
      .eq("account_id", accountId)
      .eq("customer_id", customerId)
      .eq("status", "open")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    cart = data;
  }
  if (!cart) {
    const insertPayload = {
      account_id: accountId,
      status: "open",
      items: [],
      subtotal: 0,
      discount: 0,
      total: 0,
    };
    if (conversationId) insertPayload.conversation_id = conversationId;
    if (customerId) insertPayload.customer_id = customerId;
    const { data: created, error } = await supabase.from("carts").insert(insertPayload).select("*").single();
    return { cart: created || null, error };
  }
  return { cart, error: null };
}

async function persistCart(cart) {
  const supabase = getSupabase();
  const totals = recomputeTotals(cart.items || [], Number(cart.discount) || 0);
  const { data, error } = await supabase
    .from("carts")
    .update({
      items: cart.items,
      subtotal: totals.subtotal,
      discount: totals.discount,
      total: totals.total,
      updated_at: new Date().toISOString(),
    })
    .eq("id", cart.id)
    .select("*")
    .single();
  return { cart: data, error };
}

export const createCartTools = (accountId, customerId, conversationId = null) => {
  return {
    get_or_create_cart: tool({
      description:
        "Get the customer's open shopping cart for this conversation, or create one if it doesn't exist. " +
        "Returns the cart_id and current items. Call this BEFORE adding items to a cart. " +
        "Use this when a customer wants to buy multiple products or build up an order over the conversation.",
      inputSchema: z.object({}),
      execute: async () => {
        try {
          const supabase = getSupabase();
          let cart = null;

          if (conversationId) {
            const { data } = await supabase
              .from("carts")
              .select("*")
              .eq("account_id", accountId)
              .eq("conversation_id", conversationId)
              .eq("status", "open")
              .order("created_at", { ascending: false })
              .limit(1)
              .maybeSingle();
            cart = data;
          }

          if (!cart && customerId) {
            const { data } = await supabase
              .from("carts")
              .select("*")
              .eq("account_id", accountId)
              .eq("customer_id", customerId)
              .eq("status", "open")
              .order("created_at", { ascending: false })
              .limit(1)
              .maybeSingle();
            cart = data;
          }

          if (!cart) {
            const insertPayload = {
              account_id: accountId,
              status: "open",
              items: [],
              subtotal: 0,
              discount: 0,
              total: 0,
            };
            if (conversationId) insertPayload.conversation_id = conversationId;
            if (customerId) insertPayload.customer_id = customerId;

            const { data: newCart, error } = await supabase
              .from("carts")
              .insert(insertPayload)
              .select("*")
              .single();
            if (error) {
              return { success: false, error: "Could not create cart" };
            }
            cart = newCart;
          }

          return {
            success: true,
            cart_id: cart.id,
            items: cart.items || [],
            subtotal: cart.subtotal,
            discount: cart.discount,
            total: cart.total,
            currency: cart.currency || "EGP",
            item_count: (cart.items || []).reduce((s, i) => s + i.qty, 0),
          };
        } catch (err) {
          console.error("[CART-TOOL] get_or_create_cart error:", err.message);
          return { success: false, error: err.message };
        }
      },
    }),

    add_to_cart: tool({
      description:
        "Add a product to the customer's cart. If the same product is already in the cart, the quantity is increased. " +
        "Use this when a customer says 'I want to add X', 'also add Y', 'give me 2 of those', etc. " +
        "ALWAYS pass the exact product_id from a previous search_products or recommend_products call.",
      inputSchema: z.object({
        product_id: z.string().uuid().describe("The UUID of the product to add"),
        qty: z.number().int().min(1).default(1).describe("Quantity to add (default 1)"),
        variant: z.string().optional().describe("Variant label if applicable (e.g. 'Red', 'Large')"),
      }),
      execute: async ({ product_id, qty, variant }) => {
        try {
          const supabase = getSupabase();

          // Look up product
          const { data: product, error: prodErr } = await supabase
            .from("products")
            .select("id, name, price, stock, variants, status")
            .eq("id", product_id)
            .eq("account_id", accountId)
            .single();
          if (prodErr || !product) {
            return { success: false, error: "Product not found" };
          }
          if (product.status !== "active") {
            return { success: false, error: "Product is no longer available" };
          }
          if (Number(product.stock) < qty) {
            return {
              success: false,
              error: `Only ${product.stock} in stock (requested ${qty})`,
              available_stock: Number(product.stock),
            };
          }

          // Find or create the cart
          let cart = null;
          if (conversationId) {
            const { data } = await supabase
              .from("carts")
              .select("*")
              .eq("account_id", accountId)
              .eq("conversation_id", conversationId)
              .eq("status", "open")
              .order("created_at", { ascending: false })
              .limit(1)
              .maybeSingle();
            cart = data;
          }
          if (!cart) {
            const insertPayload = {
              account_id: accountId,
              status: "open",
              items: [],
              subtotal: 0,
              discount: 0,
              total: 0,
            };
            if (conversationId) insertPayload.conversation_id = conversationId;
            if (customerId) insertPayload.customer_id = customerId;
            const { data: newCart, error } = await supabase
              .from("carts")
              .insert(insertPayload)
              .select("*")
              .single();
            if (error) return { success: false, error: "Could not create cart" };
            cart = newCart;
          }

          // Compute unit price (variant override)
          let unitPrice = Number(product.price);
          let variantLabel = null;
          if (variant && Array.isArray(product.variants)) {
            const v = product.variants.find((x) => x.label === variant || x.id === variant);
            if (v) {
              unitPrice = Number(v.price || product.price);
              variantLabel = v.label || v.id;
            }
          }

          // Merge or push
          const items = cart.items || [];
          const existingIdx = items.findIndex(
            (i) => i.product_id === product_id && (i.variant || null) === (variantLabel || null)
          );
          if (existingIdx >= 0) {
            items[existingIdx].qty += qty;
          } else {
            items.push({
              item_id: crypto.randomUUID(),
              product_id,
              name: product.name,
              price: unitPrice,
              qty,
              variant: variantLabel,
              added_at: new Date().toISOString(),
            });
          }
          cart.items = items;
          const { cart: updated, error } = await persistCart(cart);
          if (error) return { success: false, error: "Failed to update cart" };

          return {
            success: true,
            cart_id: updated.id,
            items: updated.items,
            subtotal: updated.subtotal,
            total: updated.total,
            item_count: (updated.items || []).reduce((s, i) => s + i.qty, 0),
            added: { name: product.name, qty, price: unitPrice, variant: variantLabel },
          };
        } catch (err) {
          console.error("[CART-TOOL] add_to_cart error:", err.message);
          return { success: false, error: err.message };
        }
      },
    }),

    remove_from_cart: tool({
      description:
        "Remove a product from the customer's cart. Use this when a customer says 'remove X', 'take that out', 'I don't want that anymore'.",
      inputSchema: z.object({
        product_id: z.string().uuid().describe("The UUID of the product to remove"),
        variant: z.string().optional().describe("Variant label if applicable"),
      }),
      execute: async ({ product_id, variant }) => {
        try {
          const supabase = getSupabase();
          if (!conversationId) return { success: false, error: "No active cart" };

          const { data: cart } = await supabase
            .from("carts")
            .select("*")
            .eq("account_id", accountId)
            .eq("conversation_id", conversationId)
            .eq("status", "open")
            .order("created_at", { ascending: false })
            .limit(1)
            .maybeSingle();
          if (!cart) return { success: false, error: "No open cart" };

          const before = (cart.items || []).length;
          cart.items = (cart.items || []).filter(
            (i) => !(i.product_id === product_id && (i.variant || null) === (variant || null))
          );
          const after = cart.items.length;
          if (after === before) {
            return { success: false, error: "Item not in cart" };
          }
          const { cart: updated, error } = await persistCart(cart);
          if (error) return { success: false, error: "Failed to update cart" };

          return {
            success: true,
            cart_id: updated.id,
            items: updated.items,
            subtotal: updated.subtotal,
            total: updated.total,
            item_count: (updated.items || []).reduce((s, i) => s + i.qty, 0),
          };
        } catch (err) {
          return { success: false, error: err.message };
        }
      },
    }),

    get_cart: tool({
      description:
        "Show the customer their current cart — items, quantities, subtotal, and total. " +
        "Use this when a customer asks 'what's in my cart?', 'show me my order', or before asking them to confirm checkout.",
      inputSchema: z.object({}),
      execute: async () => {
        try {
          const supabase = getSupabase();
          if (!conversationId) return { success: true, items: [], total: 0, message: "No active cart" };

          const { data: cart } = await supabase
            .from("carts")
            .select("*")
            .eq("account_id", accountId)
            .eq("conversation_id", conversationId)
            .eq("status", "open")
            .order("created_at", { ascending: false })
            .limit(1)
            .maybeSingle();
          if (!cart) {
            return { success: true, items: [], total: 0, message: "Your cart is empty" };
          }

          return {
            success: true,
            cart_id: cart.id,
            items: cart.items || [],
            subtotal: cart.subtotal,
            discount: cart.discount,
            total: cart.total,
            currency: cart.currency || "EGP",
            item_count: (cart.items || []).reduce((s, i) => s + i.qty, 0),
          };
        } catch (err) {
          return { success: false, error: err.message };
        }
      },
    }),

    checkout_cart: tool({
      description:
        "Convert the customer's cart into a finalized order. ONLY call this AFTER the customer has explicitly confirmed they want to place the order and reviewed the total (must pass confirmed: true). " +
        "This decrements inventory and creates an order record.",
      inputSchema: z.object({
        confirmed: z.boolean().describe("MUST be true ONLY after explicit customer confirmation"),
        shipping_address: z.string().min(5).describe("Customer's verified delivery address"),
        notes: z.string().optional().describe("Optional order notes"),
        payment_method: z.enum(["cod", "instapay", "vodafone_cash"]).optional().describe("Payment method"),
      }),
      execute: async ({ confirmed, shipping_address, notes, payment_method }) => {
        try {
          if (confirmed !== true) {
            return { success: false, requires_confirmation: true, error: "Customer must explicitly confirm the order summary first." };
          }
          const supabase = getSupabase();
          if (!conversationId) return { success: false, error: "No active cart" };

          const { data: cart } = await supabase
            .from("carts")
            .select("*")
            .eq("account_id", accountId)
            .eq("conversation_id", conversationId)
            .eq("status", "open")
            .order("created_at", { ascending: false })
            .limit(1)
            .maybeSingle();
          if (!cart || !cart.items || cart.items.length === 0) {
            return { success: false, error: "Cart is empty" };
          }

          const pm = payment_method || "cod";
          const isElectronic = ["instapay", "vodafone_cash"].includes(pm);
          const orderNumber = `ORD-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

          const { data: order, error: orderErr } = await supabase
            .from("orders")
            .insert({
              account_id: accountId,
              customer_id: cart.customer_id || customerId,
              order_number: orderNumber,
              items: cart.items,
              subtotal: cart.subtotal,
              shipping_cost: 0,
              total: cart.total,
              currency: cart.currency || "EGP",
              status: isElectronic ? "pending" : "confirmed",
              payment_method: pm,
              payment_status: isElectronic ? "awaiting_payment" : "pending",
              shipping_address: shipping_address.trim(),
              notes: notes || null,
              source: "ai_agent",
            })
            .select("*")
            .single();

          if (orderErr) {
            console.error("[CART-TOOL] order insert failed:", orderErr.message);
            return { success: false, error: "Failed to create order" };
          }

          // Mark cart converted
          await supabase
            .from("carts")
            .update({
              status: "converted",
              converted_order_id: order.id,
              updated_at: new Date().toISOString(),
            })
            .eq("id", cart.id)
            .eq("account_id", accountId);

          // Decrement stock (tenant-scoped!)
          for (const item of cart.items) {
            try {
              const { data: product } = await supabase
                .from("products")
                .select("stock")
                .eq("id", item.product_id)
                .eq("account_id", accountId)
                .single();
              if (product && Number(product.stock) >= item.qty) {
                await supabase
                  .from("products")
                  .update({ stock: Number(product.stock) - item.qty })
                  .eq("id", item.product_id)
                  .eq("account_id", accountId);
              }
            } catch (e) { /* ignore stock errors */ }
          }

          const targetCustomerId = cart.customer_id || customerId;
          if (targetCustomerId) {
            await recomputeCustomerOrderStats(supabase, accountId, targetCustomerId);
          }

          return {
            success: true,
            order_id: order.id,
            order_number: orderNumber,
            status: order.status,
            payment_method: pm,
            total: cart.total,
            currency: cart.currency || "EGP",
            item_count: cart.items.reduce((s, i) => s + i.qty, 0),
            message: `Order ${orderNumber} created. Total: ${cart.currency || "EGP"} ${cart.total}.`,
          };
        } catch (err) {
          console.error("[CART-TOOL] checkout error:", err.message);
          return { success: false, error: err.message };
        }
      },
    }),

    // ─── Fix #6: Update cart quantity ───
    update_cart_quantity: tool({
      description:
        "Update the quantity of a specific item in the cart. Use this when a customer says 'make it 3 instead of 5' or 'I want 2 more of the red one'. " +
        "You must specify the product name (or ID) and the NEW quantity (not the delta).",
      inputSchema: z.object({
        product_name: z.string().describe("The name of the product to update (e.g. 'Nike Air Max')"),
        variant: z.string().optional().describe("The variant name if applicable (e.g. 'Red', 'Size 42')"),
        new_quantity: z.number().int().min(1).describe("The new quantity (e.g. 3 if customer wants 3 total)"),
      }),
      execute: async ({ product_name, variant, new_quantity }) => {
        try {
          const { cart, error: cartErr } = await getOrCreateCart(accountId, customerId, conversationId);
          if (cartErr || !cart) return { success: false, error: "No active cart" };

          let items = Array.isArray(cart.items) ? cart.items : [];
          let found = false;

          items = items.map(item => {
            const matchesName = item.name?.toLowerCase().includes(product_name.toLowerCase()) ||
                                product_name.toLowerCase().includes(item.name?.toLowerCase() || "");
            const matchesVariant = !variant || item.variant?.toLowerCase().includes(variant.toLowerCase());

            if (matchesName && matchesVariant) {
              found = true;
              return { ...item, qty: new_quantity };
            }
            return item;
          });

          if (!found) {
            return { success: false, error: `Item "${product_name}" not found in cart. Current items: ${items.map(i => i.name).join(", ")}` };
          }

          const { subtotal, discount, total } = calculateCartTotals(items, cart.discount || 0);

          const { error: updateErr } = await getSupabase()
            .from("carts")
            .update({ items, subtotal, total, updated_at: new Date().toISOString() })
            .eq("id", cart.id);

          if (updateErr) return { success: false, error: "Failed to update cart" };

          return {
            success: true,
            message: `Updated ${product_name} to ${new_quantity} units.`,
            cart: { items, subtotal, discount, total, currency: cart.currency || "EGP" },
          };
        } catch (err) {
          return { success: false, error: err.message };
        }
      },
    }),

    // ─── Fix #6: Clear cart ───
    clear_cart: tool({
      description:
        "Remove ALL items from the cart and reset it to empty. Use this when a customer says 'empty my cart', 'clear everything', 'start over', or 'I changed my mind about everything'.",
      inputSchema: z.object({}),
      execute: async () => {
        try {
          const { cart, error: cartErr } = await getOrCreateCart(accountId, customerId, conversationId);
          if (cartErr || !cart) return { success: false, error: "No active cart" };

          const { error: updateErr } = await getSupabase()
            .from("carts")
            .update({
              items: [],
              subtotal: 0,
              discount: 0,
              total: 0,
              updated_at: new Date().toISOString(),
            })
            .eq("id", cart.id);

          if (updateErr) return { success: false, error: "Failed to clear cart" };

          return {
            success: true,
            message: "Cart cleared! All items removed. Ready for a fresh start.",
            cart: { items: [], subtotal: 0, discount: 0, total: 0 },
          };
        } catch (err) {
          return { success: false, error: err.message };
        }
      },
    }),
  };
};

/**
 * Consolidated Customer Memory Tools (Phase 2 Consolidation)
 *
 * Delegates reads and writes directly to the single authoritative
 * `customer_memories` system (`src/lib/ai/customer-memory.js`) instead of
 * maintaining a duplicate parallel memory store on `customers.ai_memory`.
 */
export const createCustomerMemoryTools = (accountId, customerId) => {
  const keyToCategory = (k = "") => {
    const lower = String(k).toLowerCase();
    if (lower.includes("size")) return "preference_size";
    if (lower.includes("color") || lower.includes("colour")) return "preference_color";
    if (lower.includes("budget") || lower.includes("price")) return "preference_budget";
    if (lower.includes("lang")) return "preference_language";
    if (lower.includes("style")) return "preference_style";
    if (lower.includes("brand")) return "preference_brand";
    if (lower.includes("category")) return "preference_category";
    return "communication_preference";
  };

  return {
    get_customer_preferences: tool({
      description:
        "READ-ONLY: Read the customer's authoritative structured preferences and memory records.",
      inputSchema: z.object({}),
      execute: async () => {
        if (!customerId) return { success: false, error: "No customer context" };
        try {
          const supabase = getSupabase();
          const [memories, { data: customer }] = await Promise.all([
            retrieveRelevantCustomerMemories({ accountId, customerId, agent: "sales", limit: 15 }),
            supabase
              .from("customers")
              .select("name, total_orders, total_spent, is_returning")
              .eq("id", customerId)
              .eq("account_id", accountId)
              .maybeSingle(),
          ]);

          const preferences = {};
          for (const m of memories || []) {
            preferences[m.memory_key || m.category] = m.memory_value;
          }

          return {
            success: true,
            preferences,
            memories: (memories || []).map((m) => ({
              category: m.category,
              key: m.memory_key,
              value: m.memory_value,
              provenance: m.provenance,
            })),
            customer_name: customer?.name || null,
            total_orders: customer?.total_orders || 0,
            total_spent: customer?.total_spent || 0,
          };
        } catch (err) {
          return { success: false, error: err.message };
        }
      },
    }),

    save_customer_preference: tool({
      description:
        "Save a structured preference into the authoritative customer intelligence store (e.g. size, color, budget, preferred payment, language).",
      inputSchema: z.object({
        key: z.string().describe("Preference key, e.g. 'preferred_size', 'language', 'preferred_payment'"),
        value: z.any().describe("Preference value"),
      }),
      execute: async ({ key, value }) => {
        if (!customerId) return { success: false, error: "No customer context" };
        const res = await upsertCustomerMemory({
          accountId,
          customerId,
          category: keyToCategory(key),
          memoryKey: String(key).trim().toLowerCase().slice(0, 60),
          memoryValue: typeof value === "string" ? value : JSON.stringify(value),
          provenance: "explicit",
          confidence: 0.95,
          source: "ai_tool_save_preference",
        });
        return res;
      },
    }),

    append_customer_memory: tool({
      description:
        "Record an important customer-specific fact into the authoritative customer intelligence store.",
      inputSchema: z.object({
        note: z.string().max(400).describe("Concise customer fact (max 400 chars)"),
      }),
      execute: async ({ note }) => {
        if (!customerId) return { success: false, error: "No customer context" };
        return upsertCustomerMemory({
          accountId,
          customerId,
          category: "conversation_fact",
          memoryKey: `fact_${Date.now().toString(36)}`,
          memoryValue: String(note || "").trim(),
          provenance: "observed",
          confidence: 0.85,
          source: "ai_tool_append_memory",
        });
      },
    }),
  };
};
