/**
 * GET  /api/billing/instapay-request — list subscription InstaPay payment requests for the workspace
 * POST /api/billing/instapay-request — submit a manually verified InstaPay subscription payment request (owner-only)
 *
 * SECURITY:
 * - Never auto-activates or upgrades a subscription plan on submission.
 * - Plan state only updates after explicit admin verification.
 */

import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getAuthUser } from "@/lib/auth-helper";
import { resolveEffectiveAccount } from "@/lib/team-auth";

const PLAN_PRICES_EGP = {
  starter: { monthly: 999, annual: 9588 },
  pro: { monthly: 2499, annual: 23988 },
  business: { monthly: 5999, annual: 57588 },
};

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

export async function GET(req) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { effectiveAccountId } = await resolveEffectiveAccount(user);
    const acctId = effectiveAccountId || user.id;

    const db = admin();
    const { data: requests, error } = await db
      .from("subscription_payment_requests")
      .select("id, plan, billing_cycle, amount_egp, transaction_ref, sender_handle, receipt_url, status, reviewed_at, notes, created_at")
      .eq("account_id", acctId)
      .order("created_at", { ascending: false })
      .limit(20);

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({
      requests: requests || [],
      instapayHandle: process.env.SELLORA_INSTAPAY_HANDLE || null,
      walletNumber: process.env.SELLORA_WALLET_NUMBER || null,
      stripeEnabled: Boolean(process.env.STRIPE_SECRET_KEY),
    });
  } catch (err) {
    console.error("[BILLING-INSTAPAY GET] error:", err.message);
    return NextResponse.json({ error: "Failed to load billing requests" }, { status: 500 });
  }
}

export async function POST(req) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { effectiveAccountId, role } = await resolveEffectiveAccount(user);
    const acctId = effectiveAccountId || user.id;

    if (role !== "owner" && acctId !== user.id) {
      return NextResponse.json({ error: "Only the workspace owner can submit billing upgrades" }, { status: 403 });
    }

    const body = await req.json().catch(() => null);
    if (!body) return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });

    const plan = String(body.plan || "").toLowerCase();
    const billingCycle = body.billing_cycle === "annual" ? "annual" : "monthly";
    const transactionRef = String(body.transaction_ref || "").trim();
    const senderHandle = String(body.sender_handle || "").trim().slice(0, 120);
    const receiptUrl = body.receipt_url ? String(body.receipt_url).trim().slice(0, 1000) : null;

    if (!PLAN_PRICES_EGP[plan]) {
      return NextResponse.json({ error: "Invalid plan. Choose starter, pro, or business." }, { status: 400 });
    }
    if (!transactionRef || transactionRef.length < 4) {
      return NextResponse.json({ error: "A valid InstaPay transaction reference is required" }, { status: 400 });
    }

    const amountEgp = PLAN_PRICES_EGP[plan][billingCycle];
    const db = admin();

    const { data: created, error } = await db
      .from("subscription_payment_requests")
      .insert({
        account_id: acctId,
        plan,
        billing_cycle: billingCycle,
        amount_egp: amountEgp,
        transaction_ref: transactionRef.slice(0, 120),
        sender_handle: senderHandle || null,
        receipt_url: receiptUrl,
        status: "pending_review",
      })
      .select("id, plan, billing_cycle, amount_egp, transaction_ref, status, created_at")
      .single();

    if (error) {
      if (error.code === "23505") {
        return NextResponse.json(
          { error: "This transaction reference has already been submitted" },
          { status: 409 }
        );
      }
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json(
      {
        success: true,
        request: created,
        message: "Payment request submitted for manual verification. Your plan will activate once verified.",
      },
      { status: 201 }
    );
  } catch (err) {
    console.error("[BILLING-INSTAPAY POST] error:", err.message);
    return NextResponse.json({ error: "Failed to submit payment request" }, { status: 500 });
  }
}
