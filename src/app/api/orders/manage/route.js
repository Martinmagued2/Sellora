import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { createClient as createServerClient } from "@/lib/supabase/server";
import { resolveEffectiveAccount } from "@/lib/team-auth";
import { executeMatchingFlows } from "@/lib/automation/flow-engine";
import { notify } from "@/lib/notifications";
import { recomputeCustomerOrderStats } from "@/lib/customers/order-stats";
import { notifyCustomerOnPaymentDecision } from "@/lib/payments/proof-handler";
import { fireMetaCapiPurchase } from "@/lib/marketing/meta-capi";

let _admin = null;
function admin() {
  if (!_admin) {
    _admin = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.SUPABASE_SERVICE_ROLE_KEY
    );
  }
  return _admin;
}

/**
 * POST /api/orders/manage
 * Creates a manual or omnichannel order with server-side stock validation,
 * inventory deduction, customer upsert/totals sync, and automation triggers.
 */
export async function POST(request) {
  try {
    const supabase = await createServerClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { effectiveAccountId } = await resolveEffectiveAccount(user);
    const acctId = effectiveAccountId || user.id;
    const body = await request.json();

    const {
      customer_id,
      customer_name,
      customer_phone,
      items = [],
      payment_method = "cod",
      payment_status = "pending",
      shipping_address = "",
      notes = "",
      channel = "manual",
      store_id = null,
    } = body;

    if (!Array.isArray(items) || items.length === 0) {
      return NextResponse.json({ error: "At least one order item is required" }, { status: 400 });
    }

    const db = admin();

    // Fetch workspace currency
    const { data: account } = await db.from("accounts").select("currency").eq("id", acctId).maybeSingle();
    const currency = account?.currency || "EGP";

    // Resolve or create customer (with strict tenant ownership check)
    let resolvedCustomerId = null;
    if (customer_id) {
      const { data: ownedCustomer } = await db
        .from("customers")
        .select("id")
        .eq("id", customer_id)
        .eq("account_id", acctId)
        .maybeSingle();
      if (!ownedCustomer) {
        return NextResponse.json({ error: "Customer not found" }, { status: 404 });
      }
      resolvedCustomerId = ownedCustomer.id;
    } else if (customer_name || customer_phone) {
      const { data: createdCustomer, error: custErr } = await db
        .from("customers")
        .insert({
          account_id: acctId,
          name: (customer_name || "Walk-in Customer").trim().slice(0, 120),
          phone: customer_phone ? String(customer_phone).trim().slice(0, 40) : null,
          channel,
          platform: channel,
        })
        .select("id")
        .single();
      if (!custErr && createdCustomer) resolvedCustomerId = createdCustomer.id;
    }

    // Validate products, compute authoritative total, and check stock
    const normalizedItems = [];
    let total = 0;

    for (const item of items) {
      const qty = Math.max(1, parseInt(item.quantity, 10) || 1);
      if (item.product_id) {
        const { data: product } = await db
          .from("products")
          .select("id, name, price, stock")
          .eq("id", item.product_id)
          .eq("account_id", acctId)
          .maybeSingle();

        if (!product) {
          return NextResponse.json({ error: `Product not found: ${item.product_id}` }, { status: 404 });
        }
        if (typeof product.stock === "number" && product.stock < qty) {
          return NextResponse.json(
            { error: `Insufficient stock for "${product.name}" (available: ${product.stock}, requested: ${qty})` },
            { status: 409 }
          );
        }

        const unitPrice = Number(product.price) || 0;
        total += unitPrice * qty;
        normalizedItems.push({
          product_id: product.id,
          name: product.name,
          quantity: qty,
          price: unitPrice,
        });
      } else {
        const unitPrice = Math.max(0, Number(item.price) || 0);
        total += unitPrice * qty;
        normalizedItems.push({
          name: String(item.name || "Custom Item").slice(0, 120),
          quantity: qty,
          price: unitPrice,
        });
      }
    }

    const orderNumber = `ORD-${Date.now().toString(36).toUpperCase().slice(-6)}`;

    const { data: order, error: insertErr } = await db
      .from("orders")
      .insert({
        account_id: acctId,
        store_id: store_id || null,
        customer_id: resolvedCustomerId,
        order_number: orderNumber,
        items: normalizedItems,
        total,
        currency,
        status: "pending",
        payment_method,
        payment_status,
        shipping_address: shipping_address ? String(shipping_address).slice(0, 500) : null,
        notes: notes ? String(notes).slice(0, 1000) : null,
        channel,
      })
      .select("*, customer:customers(name, phone)")
      .single();

    if (insertErr) {
      return NextResponse.json({ error: insertErr.message }, { status: 500 });
    }

    // Deduct stock for linked products
    for (const item of normalizedItems) {
      if (item.product_id) {
        const { data: p } = await db.from("products").select("stock").eq("id", item.product_id).eq("account_id", acctId).maybeSingle();
        if (p && typeof p.stock === "number") {
          await db.from("products").update({ stock: Math.max(0, p.stock - item.quantity) }).eq("id", item.product_id).eq("account_id", acctId);
        }
      }
    }

    // Recompute authoritative customer aggregates (counts ONLY confirmed+ orders; idempotent)
    if (resolvedCustomerId) {
      await recomputeCustomerOrderStats(db, acctId, resolvedCustomerId);
    }

    // Fire notification & flows best-effort
    notify(acctId, {
      category: "orders",
      type: "new_order",
      title: `New Order #${orderNumber}`,
      message: `${total} ${currency} · ${normalizedItems.length} item(s)`,
      priority: "high",
      actionUrl: "/dashboard/orders",
      related_id: order.id,
      related_type: "order",
    }).catch(() => {});

    executeMatchingFlows(acctId, {
      triggerType: "order_created",
      channel,
      orderId: order.id,
      orderTotal: total,
      customerId: resolvedCustomerId,
    }).catch(() => {});

    return NextResponse.json({ success: true, order }, { status: 201 });
  } catch (err) {
    console.error("[ORDERS-MANAGE POST] Error:", err.message);
    return NextResponse.json({ error: "Failed to create order" }, { status: 500 });
  }
}

/**
 * PATCH /api/orders/manage
 * Updates order status, payment status, shipping tracking, or executes cancellation/refund
 * with automatic stock restoration when transitioning into cancelled/returned/refunded.
 */
export async function PATCH(request) {
  try {
    const supabase = await createServerClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { effectiveAccountId } = await resolveEffectiveAccount(user);
    const acctId = effectiveAccountId || user.id;
    const body = await request.json();

    const { orderId, status, payment_status, tracking_number, shipping_carrier, notes, payment_decision } = body;
    if (!orderId) return NextResponse.json({ error: "orderId is required" }, { status: 400 });

    const db = admin();
    const { data: existing, error: fetchErr } = await db
      .from("orders")
      .select("*")
      .eq("id", orderId)
      .eq("account_id", acctId)
      .maybeSingle();

    if (fetchErr || !existing) {
      return NextResponse.json({ error: "Order not found" }, { status: 404 });
    }

    const updates = { updated_at: new Date().toISOString() };
    const validStatuses = ["pending", "confirmed", "processing", "shipped", "delivered", "cancelled", "returned"];
    const validPayStatuses = ["pending", "awaiting_payment", "pending_verification", "paid", "failed", "refunded"];

    if (status && validStatuses.includes(status)) updates.status = status;
    if (payment_status && validPayStatuses.includes(payment_status)) updates.payment_status = payment_status;
    if (typeof tracking_number === "string") updates.tracking_number = tracking_number.trim().slice(0, 120);
    if (typeof shipping_carrier === "string") updates.shipping_carrier = shipping_carrier.trim().slice(0, 80);
    if (typeof notes === "string") updates.notes = notes.slice(0, 1000);

    // Explicit merchant approval / rejection of electronic payment proof (Phase 5.4)
    if (payment_decision === "approve") {
      updates.payment_status = "paid";
      updates.payment_verified_at = new Date().toISOString();
      if (existing.status === "pending" && !updates.status) {
        updates.status = "confirmed";
      }
    } else if (payment_decision === "reject") {
      updates.payment_status = "failed";
    }

    // Restore stock if transitioning from non-cancelled into cancelled/returned (supports both `quantity` and `qty` item keys)
    const wasRestored = ["cancelled", "returned"].includes(existing.status);
    const isNowCancelled = updates.status && ["cancelled", "returned"].includes(updates.status);

    if (!wasRestored && isNowCancelled && Array.isArray(existing.items)) {
      for (const item of existing.items) {
        const itemQty = Number(item.quantity ?? item.qty ?? 0);
        if (item.product_id && itemQty > 0) {
          const { data: p } = await db.from("products").select("stock").eq("id", item.product_id).eq("account_id", acctId).maybeSingle();
          if (p && typeof p.stock === "number") {
            await db.from("products").update({ stock: p.stock + itemQty }).eq("id", item.product_id).eq("account_id", acctId);
          }
        }
      }
    }

    const { data: updated, error: updateErr } = await db
      .from("orders")
      .update(updates)
      .eq("id", orderId)
      .eq("account_id", acctId)
      .select("*, customer:customers(name, phone)")
      .single();

    if (updateErr) return NextResponse.json({ error: updateErr.message }, { status: 500 });

    // Recompute authoritative customer order count & spend whenever order/payment state changes
    if (updated.customer_id && (updates.status !== undefined || updates.payment_status !== undefined)) {
      await recomputeCustomerOrderStats(db, acctId, updated.customer_id);
    }

    // Notify customer on their messaging channel when merchant approves or rejects payment proof
    let customerNotified = false;
    if (payment_decision === "approve" || payment_decision === "reject") {
      const notifyRes = await notifyCustomerOnPaymentDecision({
        db,
        accountId: acctId,
        order: updated,
        decision: payment_decision,
      }).catch(() => ({ notified: false }));
      customerNotified = Boolean(notifyRes?.notified);

      // Fire server-side Meta CAPI Purchase event upon merchant approval of electronic payment
      if (payment_decision === "approve") {
        fireMetaCapiPurchase({
          db,
          accountId: acctId,
          order: updated,
          actionSource: updated.channel === "storefront" ? "website" : "chat",
        }).catch(() => {});
      }
    }

    if (updates.status && updates.status !== existing.status) {
      executeMatchingFlows(acctId, {
        triggerType: "order_status_changed",
        orderId: updated.id,
        orderStatus: updates.status,
        orderTotal: updated.total,
        customerId: updated.customer_id,
      }).catch(() => {});
    }

    return NextResponse.json({
      success: true,
      order: updated,
      stockRestored: !wasRestored && isNowCancelled,
      customerNotified,
    });
  } catch (err) {
    console.error("[ORDERS-MANAGE PATCH] Error:", err.message);
    return NextResponse.json({ error: "Failed to update order" }, { status: 500 });
  }
}
