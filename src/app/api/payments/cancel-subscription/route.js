import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { createClient as createServerClient } from "@/lib/supabase/server";
import { resolveEffectiveAccount } from "@/lib/team-auth";
import { logSecurityEvent } from "@/lib/security-logger";

let _supabaseAdmin = null;
function getSupabaseAdmin() {
  if (!_supabaseAdmin) {
    _supabaseAdmin = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.SUPABASE_SERVICE_ROLE_KEY
    );
  }
  return _supabaseAdmin;
}

/**
 * POST /api/payments/cancel-subscription
 * Cancels auto-renewal for the current merchant subscription.
 * Preserves access until subscription_ends_at (or immediately sets status to cancelled if expired/trial).
 * Only the account owner can cancel a subscription.
 */
export async function POST(req) {
  try {
    const supabase = await createServerClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { effectiveAccountId, role } = await resolveEffectiveAccount(user);
    if (role !== "owner" || effectiveAccountId !== user.id) {
      return NextResponse.json({ error: "Only the workspace owner can manage subscriptions" }, { status: 403 });
    }

    const body = await req.json().catch(() => ({}));
    const reason = typeof body?.reason === "string" ? body.reason.slice(0, 500) : null;

    const admin = getSupabaseAdmin();
    const { data: account, error: fetchErr } = await admin
      .from("accounts")
      .select("id, plan, plan_status, subscription_ends_at")
      .eq("id", user.id)
      .single();

    if (fetchErr || !account) {
      return NextResponse.json({ error: "Account not found" }, { status: 404 });
    }

    const now = new Date();
    const endsAt = account.subscription_ends_at ? new Date(account.subscription_ends_at) : null;
    const hasRemainingPaidTime = endsAt && endsAt > now;
    const nextStatus = hasRemainingPaidTime ? "cancelling" : "cancelled";

    const { error: updateErr } = await admin
      .from("accounts")
      .update({
        plan_status: nextStatus,
        updated_at: now.toISOString(),
      })
      .eq("id", user.id);

    if (updateErr) {
      return NextResponse.json({ error: "Failed to update subscription status" }, { status: 500 });
    }

    await logSecurityEvent({
      eventType: "subscription_cancelled",
      userId: user.id,
      ipAddress: req.headers.get("x-forwarded-for") || "unknown",
      route: "/api/payments/cancel-subscription",
      details: { previous_plan: account.plan, next_status: nextStatus, reason },
    }).catch(() => {});

    return NextResponse.json({
      success: true,
      plan_status: nextStatus,
      access_until: hasRemainingPaidTime ? account.subscription_ends_at : now.toISOString(),
    });
  } catch (err) {
    console.error("[CANCEL-SUBSCRIPTION] Error:", err.message);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
