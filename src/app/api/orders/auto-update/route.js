/** POST /api/orders/auto-update — auto-update order status based on payment/shipping events */
import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getAuthUser } from "@/lib/auth-helper";
import { resolveEffectiveAccount } from "@/lib/team-auth";
import { sendWhatsAppMessage } from "@/lib/whatsapp";
import { decryptToken } from "@/lib/token-encryption";
import { recomputeCustomerOrderStats } from "@/lib/customers/order-stats";

let _adminClient = null;
function getAdminClient() {
  if (!_adminClient) _adminClient = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  return _adminClient;
}

export async function POST(req) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const { orderId, newStatus, paymentStatus } = await req.json();
    if (!orderId) return NextResponse.json({ error: "orderId required" }, { status: 400 });

    const { effectiveAccountId } = await resolveEffectiveAccount(user);
    const acctId = effectiveAccountId || user.id;

    const admin = getAdminClient();
    const { data: order } = await admin.from("orders")
      .select("id, order_number, status, payment_status, total, currency, customer_id, channel, items, customers(name, phone), accounts(whatsapp_access_token, whatsapp_phone_number_id, business_name)")
      .eq("id", orderId).eq("account_id", acctId).single();
    if (!order) return NextResponse.json({ error: "Order not found" }, { status: 404 });

    const update = {};
    let shouldNotify = false;
    let notificationMsg = "";

    // Payment received → auto-confirm order
    if (paymentStatus === "paid" && order.payment_status !== "paid") {
      update.payment_status = "paid";
      if (order.status === "pending") update.status = "confirmed";
      shouldNotify = true;
      notificationMsg = `✅ Payment received for order ${order.order_number}! Your order is now confirmed. We'll ship it soon.`;
    }

    // Status changed
    if (newStatus && newStatus !== order.status) {
      update.status = newStatus;
      if (newStatus === "shipped") {
        update.shipped_at = new Date().toISOString();
        shouldNotify = true;
        notificationMsg = `📦 Your order ${order.order_number} has been shipped!`;
      } else if (newStatus === "delivered") {
        update.delivered_at = new Date().toISOString();
        shouldNotify = true;
        notificationMsg = `🎉 Your order ${order.order_number} has been delivered! How was your experience?`;
      } else if (newStatus === "confirmed") {
        shouldNotify = true;
        notificationMsg = `✅ Your order ${order.order_number} has been confirmed! Total: ${order.currency} ${order.total}.`;
      } else if (newStatus === "cancelled") {
        shouldNotify = true;
        notificationMsg = `❌ Your order ${order.order_number} has been cancelled. If this is a mistake, please contact us.`;
      }
    }

    if (Object.keys(update).length === 0) return NextResponse.json({ success: true, message: "No changes needed" });

    // Restore stock when transitioning from non-cancelled into cancelled/returned
    const wasRestored = ["cancelled", "returned"].includes(order.status);
    const isNowCancelled = update.status && ["cancelled", "returned"].includes(update.status);
    if (!wasRestored && isNowCancelled && Array.isArray(order.items)) {
      for (const item of order.items) {
        const qty = Number(item.quantity ?? item.qty ?? 0);
        if (item.product_id && qty > 0) {
          const { data: p } = await admin.from("products").select("stock").eq("id", item.product_id).eq("account_id", acctId).maybeSingle();
          if (p && typeof p.stock === "number") {
            await admin.from("products").update({ stock: p.stock + qty }).eq("id", item.product_id).eq("account_id", acctId);
          }
        }
      }
    }

    await admin.from("orders").update(update).eq("id", orderId).eq("account_id", acctId);

    // Recompute authoritative customer order stats (only counts confirmed/processing/shipped/delivered)
    if (order.customer_id) {
      await recomputeCustomerOrderStats(admin, acctId, order.customer_id);
    }

    // Send WhatsApp notification
    if (shouldNotify && order.channel === "whatsapp" && order.customers?.phone && order.accounts?.whatsapp_access_token) {
      try {
        await sendWhatsAppMessage({
          to: order.customers.phone,
          message: notificationMsg,
          phoneNumberId: order.accounts.whatsapp_phone_number_id,
          accessToken: decryptToken(order.accounts.whatsapp_access_token),
        });
      } catch (e) { console.warn("[ORDER-AUTO] notify failed:", e.message); }
    }

    return NextResponse.json({ success: true, update, notified: shouldNotify });
  } catch (e) { return NextResponse.json({ error: "Server error" }, { status: 500 }); }
}
