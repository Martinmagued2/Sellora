import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getAuthUser } from "@/lib/auth-helper";
import { resolveEffectiveAccount } from "@/lib/team-auth";
import {
  upsertCustomerMemory,
  deleteCustomerMemory,
  purgeExpiredMemories,
  purgeCustomerIntelligence,
  MEMORY_CATEGORIES,
} from "@/lib/ai/customer-memory";

let _admin = null;
function getAdmin() {
  if (!_admin) {
    _admin = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.SUPABASE_SERVICE_ROLE_KEY
    );
  }
  return _admin;
}

/**
 * GET /api/ai/operations/memories?customerId=...&category=...
 * List active structured customer memories for this merchant (strictly tenant-isolated).
 */
export async function GET(request) {
  const user = await getAuthUser(request);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const { effectiveAccountId } = await resolveEffectiveAccount(user);
    const accountId = effectiveAccountId || user.id;

    const { searchParams } = new URL(request.url);
    const customerId = searchParams.get("customerId");
    const category = searchParams.get("category");

    let query = getAdmin()
      .from("customer_memories")
      .select("*, customer:customers(id, name, phone)")
      .eq("account_id", accountId)
      .eq("status", "active")
      .order("updated_at", { ascending: false })
      .limit(100);

    if (customerId) query = query.eq("customer_id", customerId);
    if (category && category !== "all") query = query.eq("category", category);

    const { data, error } = await query;
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    return NextResponse.json({
      success: true,
      memories: data || [],
      categories: MEMORY_CATEGORIES,
    });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

/**
 * POST /api/ai/operations/memories — Create/update a structured customer memory or purge expired.
 */
export async function POST(request) {
  const user = await getAuthUser(request);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const { effectiveAccountId, role } = await resolveEffectiveAccount(user);
    const accountId = effectiveAccountId || user.id;
    const body = await request.json();

    if (body.action === "purge_expired") {
      const res = await purgeExpiredMemories(accountId);
      return NextResponse.json(res);
    }

    if (body.action === "purge_customer") {
      if (role === "agent") {
        return NextResponse.json({ error: "Only owners and admins can purge customer intelligence" }, { status: 403 });
      }
      const res = await purgeCustomerIntelligence({ accountId, customerId: body.customerId });
      if (!res.success) return NextResponse.json({ error: res.error }, { status: 400 });
      return NextResponse.json(res);
    }

    const res = await upsertCustomerMemory({
      accountId,
      customerId: body.customerId,
      category: body.category,
      memoryKey: body.memoryKey,
      memoryValue: body.memoryValue,
      provenance: body.provenance || "explicit",
      confidence: body.confidence ?? 0.95,
      source: "merchant_edit",
      expiresAt: body.expiresAt || null,
    });

    if (!res.success) {
      return NextResponse.json({ error: res.error }, { status: res.blocked ? 400 : 500 });
    }
    return NextResponse.json(res);
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

/**
 * DELETE /api/ai/operations/memories?id=... — Soft-delete a customer memory.
 */
export async function DELETE(request) {
  const user = await getAuthUser(request);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const { effectiveAccountId } = await resolveEffectiveAccount(user);
    const accountId = effectiveAccountId || user.id;
    const { searchParams } = new URL(request.url);
    const memoryId = searchParams.get("id");

    const res = await deleteCustomerMemory({ accountId, memoryId });
    if (!res.success) return NextResponse.json({ error: res.error }, { status: 400 });
    return NextResponse.json({ success: true });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
