/**
 * GET /api/orders/public-checkout?orderId=<uuid>
 * Public read-only order summary for the buyer checkout page (/checkout/[orderId]).
 * Returns ONLY non-sensitive order totals + merchant InstaPay/Wallet handle.
 */

import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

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

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(req) {
  try {
    const { searchParams } = new URL(req.url);
    const orderId = searchParams.get("orderId");
    if (!orderId || !UUID_REGEX.test(orderId)) {
      return NextResponse.json({ error: "Valid orderId is required" }, { status: 400 });
    }

    const db = admin();
    const { data: order, error } = await db
      .from("orders")
      .select("id, account_id, order_number, items, total, currency, status, payment_status, payment_method, created_at")
      .eq("id", orderId)
      .maybeSingle();

    if (error || !order) {
      return NextResponse.json({ error: "Order not found" }, { status: 404 });
    }

    const { data: account } = await db
      .from("accounts")
      .select("business_name, instapay_handle, wallet_number, wallet_provider")
      .eq("id", order.account_id)
      .maybeSingle();

    return NextResponse.json({
      order: {
        id: order.id,
        order_number: order.order_number,
        items: order.items || [],
        total: order.total,
        currency: order.currency || "EGP",
        status: order.status,
        payment_status: order.payment_status,
        payment_method: order.payment_method,
        created_at: order.created_at,
      },
      merchant: {
        business_name: account?.business_name || "Sellora Merchant",
        instapay_handle: account?.instapay_handle || null,
        wallet_number: account?.wallet_number || null,
        wallet_provider: account?.wallet_provider || "vodafone_cash",
      },
    });
  } catch (err) {
    console.error("[PUBLIC-CHECKOUT] error:", err.message);
    return NextResponse.json({ error: "Failed to load order" }, { status: 500 });
  }
}
