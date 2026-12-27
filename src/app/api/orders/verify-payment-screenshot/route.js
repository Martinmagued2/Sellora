/**
 * POST /api/orders/verify-payment-screenshot
 * Body: { orderId, imageUrl }
 *
 * Uses VLM (vision AI) to scan a payment screenshot (InstaPay, Vodafone Cash, etc.)
 * Extracts: transaction reference, amount paid, sender phone, date
 * Cross-checks amount against order total
 * Updates order with OCR result
 */
import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getAuthUser } from "@/lib/auth-helper";
import { canAccessAccount } from "@/lib/team-auth";
import { analyzeAndAttachPaymentProof } from "@/lib/payments/proof-handler";

let _admin = null;
function admin() {
  if (!_admin)
    _admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  return _admin;
}

export async function POST(req) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { orderId, imageUrl } = await req.json();
    if (!orderId || !imageUrl) {
      return NextResponse.json({ error: "orderId and imageUrl required" }, { status: 400 });
    }

    const db = admin();

    // Get the order
    const { data: order, error: orderErr } = await db
      .from("orders")
      .select("id, account_id, total, currency, order_number, payment_status, customer_id")
      .eq("id", orderId)
      .maybeSingle();

    if (orderErr || !order) {
      return NextResponse.json({ error: "Order not found" }, { status: 404 });
    }

    // Verify access
    const hasAccess = await canAccessAccount(user, order.account_id);
    if (!hasAccess) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const outcome = await analyzeAndAttachPaymentProof({
      db,
      accountId: order.account_id,
      order,
      imageUrl,
      actorId: user.id,
    });

    return NextResponse.json({
      success: true,
      ...outcome,
    });
  } catch (e) {
    console.error("[VERIFY-PAYMENT] error:", e);
    return NextResponse.json({ error: "Server error: " + e.message }, { status: 500 });
  }
}
