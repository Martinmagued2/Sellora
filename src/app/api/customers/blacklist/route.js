/**
 * POST /api/customers/blacklist
 *
 * Authenticated workspace endpoint to blacklist or unblacklist a customer
 * (COD Fake-Order Shield). Strictly scoped to effectiveAccountId.
 */

import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getAuthUser } from "@/lib/auth-helper";
import { resolveEffectiveAccount } from "@/lib/team-auth";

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

export async function POST(request) {
  try {
    const user = await getAuthUser(request);
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { effectiveAccountId } = await resolveEffectiveAccount(user);
    const acctId = effectiveAccountId || user.id;

    const body = await request.json();
    const { customerId, is_blacklisted, reason = "" } = body || {};

    if (!customerId || typeof is_blacklisted !== "boolean") {
      return NextResponse.json(
        { error: "customerId and boolean is_blacklisted are required" },
        { status: 400 }
      );
    }

    const db = admin();
    const { data: customer, error: updateErr } = await db
      .from("customers")
      .update({
        is_blacklisted,
        blacklist_reason: is_blacklisted ? String(reason || "Flagged by merchant").slice(0, 240) : null,
        blacklisted_at: is_blacklisted ? new Date().toISOString() : null,
      })
      .eq("id", customerId)
      .eq("account_id", acctId)
      .select("id, name, phone, is_blacklisted, blacklist_reason, blacklisted_at")
      .maybeSingle();

    if (updateErr) {
      return NextResponse.json({ error: updateErr.message }, { status: 500 });
    }
    if (!customer) {
      return NextResponse.json({ error: "Customer not found" }, { status: 404 });
    }

    return NextResponse.json({ success: true, customer });
  } catch (err) {
    console.error("[CUSTOMERS-BLACKLIST] Error:", err?.message);
    return NextResponse.json({ error: "Failed to update blacklist status" }, { status: 500 });
  }
}
