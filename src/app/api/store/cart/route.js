/**
 * Public Storefront Cart & Checkout API
 * POST /api/store/cart
 *
 * Actions:
 *   - "sync" (default): Validates items against server-side product prices/stock,
 *     persists the cart in `carts` + `abandoned_carts` (channel: "storefront"),
 *     and notifies the merchant once per new cart session.
 *   - "checkout": Creates/matches the customer, creates a real order in `orders`,
 *     decrements stock, marks the cart converted & abandoned cart recovered,
 *     and sends a high-priority order notification to the merchant.
 *
 * Security:
 *   - Never trusts client-supplied accountId or product prices.
 *   - Resolves accountId strictly from active `stores.slug`.
 *   - Verifies all product prices, variants, and stock strictly from `products`.
 */

import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { notify } from "@/lib/notifications";

let _adminClient = null;
function getAdminClient() {
  if (!_adminClient) {
    _adminClient = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.SUPABASE_SERVICE_ROLE_KEY
    );
  }
  return _adminClient;
}

const VALID_PAYMENT_METHODS = ["cod", "instapay", "vodafone_cash"];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function resolveVariantPrice(product, variantLabel) {
  const basePrice = Number(product.price) || 0;
  if (!variantLabel || !Array.isArray(product.variants)) return basePrice;
  const match = product.variants.find(
    (v) => (v.label || v.name || "").toLowerCase() === String(variantLabel).toLowerCase()
  );
  if (match && match.price != null && Number(match.price) > 0) {
    return Number(match.price);
  }
  return basePrice;
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
    }

    const {
      slug,
      cartId = null,
      abandonedCartId = null,
      items: rawItems = [],
      action = "sync",
      customer = null,
      paymentMethod = "cod",
    } = body;

    if (!slug || typeof slug !== "string") {
      return NextResponse.json({ error: "Store slug is required" }, { status: 400 });
    }
    if (!Array.isArray(rawItems) || rawItems.length > 50) {
      return NextResponse.json({ error: "Invalid cart items" }, { status: 400 });
    }

    const admin = getAdminClient();

    // 1. Resolve store & tenant strictly server-side from slug
    const { data: store, error: storeErr } = await admin
      .from("stores")
      .select("id, account_id, slug, name, is_active, accounts!inner(currency, business_name)")
      .eq("slug", slug.trim())
      .eq("is_active", true)
      .single();

    if (storeErr || !store) {
      return NextResponse.json({ error: "Store not found" }, { status: 404 });
    }

    const accountId = store.account_id;
    const currency = store.accounts?.currency || "EGP";

    // 2. Validate & re-price every item strictly from `products` table
    const productIds = [
      ...new Set(
        rawItems
          .map((i) => i?.productId || i?.product_id)
          .filter((id) => typeof id === "string" && UUID_RE.test(id))
      ),
    ];

    let productMap = new Map();
    if (productIds.length > 0) {
      const { data: dbProducts, error: prodErr } = await admin
        .from("products")
        .select("id, name, price, currency, stock, variants, image_urls, status")
        .in("id", productIds)
        .eq("account_id", accountId)
        .eq("status", "active");

      if (prodErr) {
        console.error("[STORE-CART] Product lookup error:", prodErr.message);
        return NextResponse.json({ error: "Failed to verify products" }, { status: 500 });
      }
      for (const p of dbProducts || []) {
        productMap.set(p.id, p);
      }
    }

    const verifiedItems = [];
    for (const raw of rawItems) {
      const pid = raw?.productId || raw?.product_id;
      const product = productMap.get(pid);
      if (!product) continue;

      const requestedQty = Math.max(1, Math.min(99, parseInt(raw.qty ?? raw.quantity ?? 1, 10) || 1));
      const availableStock = Number(product.stock ?? 0);
      if (availableStock <= 0) {
        if (action === "checkout") {
          return NextResponse.json(
            { error: `"${product.name}" is currently out of stock.` },
            { status: 409 }
          );
        }
        continue;
      }

      const finalQty = Math.min(requestedQty, availableStock);
      const variant = raw.variant ? String(raw.variant).slice(0, 120) : null;
      const unitPrice = resolveVariantPrice(product, variant);

      verifiedItems.push({
        product_id: product.id,
        name: product.name,
        price: unitPrice,
        qty: finalQty,
        variant,
        image_url: Array.isArray(product.image_urls) ? product.image_urls[0] || null : null,
      });
    }

    const subtotal = verifiedItems.reduce((sum, item) => sum + item.price * item.qty, 0);
    const total = subtotal;
    const totalQty = verifiedItems.reduce((sum, item) => sum + item.qty, 0);
    const nowIso = new Date().toISOString();

    // 3. Upsert `carts` row scoped to this merchant
    let persistedCartId = null;
    let isNewCart = false;

    if (cartId && UUID_RE.test(cartId)) {
      const { data: existingCart } = await admin
        .from("carts")
        .select("id")
        .eq("id", cartId)
        .eq("account_id", accountId)
        .eq("status", "open")
        .maybeSingle();

      if (existingCart) {
        persistedCartId = existingCart.id;
        await admin
          .from("carts")
          .update({
            items: verifiedItems,
            subtotal,
            discount: 0,
            total,
            updated_at: nowIso,
          })
          .eq("id", persistedCartId);
      }
    }

    if (!persistedCartId && verifiedItems.length > 0) {
      const { data: createdCart, error: createCartErr } = await admin
        .from("carts")
        .insert({
          account_id: accountId,
          status: "open",
          items: verifiedItems,
          subtotal,
          discount: 0,
          total,
        })
        .select("id")
        .single();

      if (!createCartErr && createdCart) {
        persistedCartId = createdCart.id;
        isNewCart = true;
      }
    }

    // 4. Mirror into `abandoned_carts` so the business sees storefront carts in Dashboard -> Abandoned Carts
    let persistedAbandonedId = null;
    if (abandonedCartId && UUID_RE.test(abandonedCartId)) {
      const { data: existingAbandoned } = await admin
        .from("abandoned_carts")
        .select("id")
        .eq("id", abandonedCartId)
        .eq("account_id", accountId)
        .maybeSingle();

      if (existingAbandoned) {
        persistedAbandonedId = existingAbandoned.id;
        await admin
          .from("abandoned_carts")
          .update({
            items: verifiedItems,
            cart_value: total,
            status: verifiedItems.length > 0 ? "abandoned" : "expired",
            abandoned_at: nowIso,
            updated_at: nowIso,
          })
          .eq("id", persistedAbandonedId);
      }
    }

    if (!persistedAbandonedId && verifiedItems.length > 0) {
      try {
        const { data: createdAbandoned } = await admin
          .from("abandoned_carts")
          .insert({
            account_id: accountId,
            channel: "storefront",
            items: verifiedItems,
            cart_value: total,
            status: "abandoned",
            abandoned_at: nowIso,
          })
          .select("id")
          .single();
        if (createdAbandoned) {
          persistedAbandonedId = createdAbandoned.id;
        }
      } catch (abandonedErr) {
        console.warn("[STORE-CART] abandoned_carts mirror warning:", abandonedErr?.message);
      }
    }

    // 5. If this is a sync request, notify merchant once per new cart session and return
    if (action !== "checkout") {
      if (isNewCart && verifiedItems.length > 0) {
        const firstItem = verifiedItems[0].name;
        const moreText = verifiedItems.length > 1 ? ` +${verifiedItems.length - 1} more` : "";
        try {
          await notify(accountId, {
            category: "orders",
            type: "storefront_cart",
            title: "Shopper added items to cart",
            message: `${firstItem}${moreText} (${total.toLocaleString()} ${currency}) in ${store.name}`,
            priority: "normal",
            actionUrl: "/dashboard/abandoned-carts",
            actionLabel: "View Carts",
            related_id: persistedAbandonedId || persistedCartId || undefined,
            related_type: "cart",
          });
        } catch (notifErr) {
          console.warn("[STORE-CART] notify warning:", notifErr?.message);
        }
      }

      return NextResponse.json({
        success: true,
        cartId: persistedCartId,
        abandonedCartId: persistedAbandonedId,
        items: verifiedItems,
        subtotal,
        total,
        totalQty,
        currency,
      });
    }

    // ═══ CHECKOUT FLOW ═══
    if (verifiedItems.length === 0) {
      return NextResponse.json({ error: "Your cart is empty" }, { status: 400 });
    }

    const customerName = String(customer?.name || "").trim();
    const customerPhone = String(customer?.phone || "").trim();
    const shippingAddress = String(customer?.address || "").trim();
    const customerNotes = String(customer?.notes || "").trim();

    if (!customerName || !customerPhone) {
      return NextResponse.json(
        { error: "Customer name and phone number are required to place an order" },
        { status: 400 }
      );
    }

    const safePaymentMethod = VALID_PAYMENT_METHODS.includes(paymentMethod) ? paymentMethod : "cod";

    // 6. Find or create customer scoped to this merchant
    let customerId = null;
    const { data: existingCustomer } = await admin
      .from("customers")
      .select("id")
      .eq("account_id", accountId)
      .eq("phone", customerPhone)
      .maybeSingle();

    if (existingCustomer) {
      customerId = existingCustomer.id;
    } else {
      const { data: newCustomer } = await admin
        .from("customers")
        .insert({
          account_id: accountId,
          name: customerName,
          phone: customerPhone,
          channel: "storefront",
          platform_id: `storefront:${customerPhone}`,
        })
        .select("id")
        .single();
      if (newCustomer) customerId = newCustomer.id;
    }

    // 7. Create real order in `orders`
    const orderNumber = `ORD-${Date.now().toString().slice(-6)}`;
    const { data: order, error: orderErr } = await admin
      .from("orders")
      .insert({
        account_id: accountId,
        customer_id: customerId,
        order_number: orderNumber,
        items: verifiedItems.map((i) => ({
          product_id: i.product_id,
          name: i.name,
          price: i.price,
          quantity: i.qty,
          variant: i.variant,
        })),
        subtotal,
        total,
        currency,
        status: "pending",
        channel: "storefront",
        payment_method: safePaymentMethod,
        payment_status: "unpaid",
        shipping_address: shippingAddress || null,
        notes: [
          `Storefront: ${store.name}`,
          `Customer: ${customerName} (${customerPhone})`,
          customerNotes ? `Notes: ${customerNotes}` : null,
        ]
          .filter(Boolean)
          .join(" | "),
      })
      .select("id, order_number, total, currency, status")
      .single();

    if (orderErr || !order) {
      console.error("[STORE-CART] Order creation error:", orderErr?.message);
      return NextResponse.json({ error: "Failed to place order. Please try again." }, { status: 500 });
    }

    // 8. Decrement stock safely
    for (const item of verifiedItems) {
      try {
        const currentProduct = productMap.get(item.product_id);
        const currentStock = Number(currentProduct?.stock ?? 0);
        if (currentStock >= item.qty) {
          await admin
            .from("products")
            .update({ stock: currentStock - item.qty })
            .eq("id", item.product_id)
            .eq("account_id", accountId);
        }
      } catch {
        // Non-fatal stock decrement error
      }
    }

    // 9. Mark cart converted & abandoned cart recovered
    if (persistedCartId) {
      try {
        await admin
          .from("carts")
          .update({
            status: "converted",
            converted_order_id: order.id,
            customer_id: customerId,
            updated_at: nowIso,
          })
          .eq("id", persistedCartId);
      } catch {}
    }

    if (persistedAbandonedId) {
      try {
        await admin
          .from("abandoned_carts")
          .update({
            status: "recovered",
            customer_id: customerId,
            recovered_at: nowIso,
            recovery_revenue: total,
            recovery_order_id: order.id,
            updated_at: nowIso,
          })
          .eq("id", persistedAbandonedId);
      } catch {}
    }

    // 10. Notify merchant of the new storefront order
    try {
      await notify(accountId, {
        category: "orders",
        type: "new_order",
        title: `New Storefront Order ${order.order_number}`,
        message: `${customerName} ordered ${totalQty} item${totalQty === 1 ? "" : "s"} (${total.toLocaleString()} ${currency}) via ${store.name}`,
        priority: "high",
        actionUrl: "/dashboard/orders",
        actionLabel: "View Order",
        related_id: order.id,
        related_type: "order",
      });
    } catch (notifErr) {
      console.warn("[STORE-CART] Order notify warning:", notifErr?.message);
    }

    return NextResponse.json({
      success: true,
      order: {
        id: order.id,
        order_number: order.order_number,
        total: order.total,
        currency: order.currency || currency,
        status: order.status,
      },
    });
  } catch (err) {
    console.error("[STORE-CART] Unhandled error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
