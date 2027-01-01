/**
 * Merchant Profitability & Expense Ledger API
 *
 * GET    /api/profitability?range=30d   — True Net Profit report (Revenue - COGS - Expenses)
 * POST   /api/profitability             — Log a merchant expense (ads, packaging, shipping_loss, etc.)
 * DELETE /api/profitability?id=<uuid>   — Delete a merchant expense (owner/admin scoped)
 */

import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getAuthUser } from "@/lib/auth-helper";
import { resolveEffectiveAccount } from "@/lib/team-auth";
import { computeProfitabilityMetrics } from "@/lib/profitability";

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

const VALID_CATEGORIES = new Set([
  "ads",
  "packaging",
  "shipping_loss",
  "salaries",
  "rent",
  "software",
  "other",
]);

function getRangeCutoff(range) {
  const days = range === "7d" ? 7 : range === "90d" ? 90 : range === "all" ? null : 30;
  if (!days) return null;
  const d = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  return { iso: d.toISOString(), dateOnly: d.toISOString().slice(0, 10) };
}

export async function GET(request) {
  try {
    const user = await getAuthUser(request);
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { effectiveAccountId } = await resolveEffectiveAccount(user);
    const acctId = effectiveAccountId || user.id;

    const { searchParams } = new URL(request.url);
    const range = searchParams.get("range") || "30d";
    const cutoff = getRangeCutoff(range);

    const db = admin();

    const { data: account } = await db
      .from("accounts")
      .select("currency")
      .eq("id", acctId)
      .maybeSingle();
    const currency = account?.currency || "EGP";

    let ordersQuery = db
      .from("orders")
      .select("id, status, total, shipping_cost, items, created_at")
      .eq("account_id", acctId);
    if (cutoff) ordersQuery = ordersQuery.gte("created_at", cutoff.iso);

    let expensesQuery = db
      .from("merchant_expenses")
      .select("*")
      .eq("account_id", acctId)
      .order("expense_date", { ascending: false })
      .limit(200);
    if (cutoff) expensesQuery = expensesQuery.gte("expense_date", cutoff.dateOnly);

    const [ordersRes, productsRes, expensesRes] = await Promise.all([
      ordersQuery,
      db.from("products").select("id, name, cost_price").eq("account_id", acctId),
      expensesQuery,
    ]);

    const migrationPending = Boolean(
      expensesRes.error && (expensesRes.error.code === "42P01" || /does not exist|schema cache/i.test(expensesRes.error.message || ""))
    );
    const expenses = migrationPending ? [] : expensesRes.data || [];

    const summary = computeProfitabilityMetrics({
      orders: ordersRes.data || [],
      products: productsRes.data || [],
      expenses,
    });

    return NextResponse.json({
      success: true,
      range,
      currency,
      migrationPending,
      summary,
      expenses,
    });
  } catch (err) {
    console.error("[PROFITABILITY GET] Error:", err?.message);
    return NextResponse.json({ error: "Failed to load profitability data" }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const user = await getAuthUser(request);
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { effectiveAccountId, role } = await resolveEffectiveAccount(user);
    const acctId = effectiveAccountId || user.id;
    if (role && role !== "owner" && role !== "admin") {
      return NextResponse.json({ error: "Only owners and admins can record expenses" }, { status: 403 });
    }

    const body = await request.json();
    const title = String(body?.title || "").trim().slice(0, 140);
    const category = VALID_CATEGORIES.has(body?.category) ? body.category : "other";
    const amount = Number(body?.amount);
    const expenseDate = body?.expense_date ? String(body.expense_date).slice(0, 10) : new Date().toISOString().slice(0, 10);
    const notes = body?.notes ? String(body.notes).trim().slice(0, 500) : null;

    if (!title || !Number.isFinite(amount) || amount < 0) {
      return NextResponse.json({ error: "Valid title and non-negative amount are required" }, { status: 400 });
    }

    const db = admin();
    const { data: acct } = await db.from("accounts").select("currency").eq("id", acctId).maybeSingle();

    const { data: expense, error } = await db
      .from("merchant_expenses")
      .insert({
        account_id: acctId,
        title,
        category,
        amount: Number(amount.toFixed(2)),
        currency: acct?.currency || "EGP",
        expense_date: expenseDate,
        notes,
        created_by: user.id,
      })
      .select("*")
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ success: true, expense }, { status: 201 });
  } catch (err) {
    console.error("[PROFITABILITY POST] Error:", err?.message);
    return NextResponse.json({ error: "Failed to create expense" }, { status: 500 });
  }
}

export async function DELETE(request) {
  try {
    const user = await getAuthUser(request);
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { effectiveAccountId, role } = await resolveEffectiveAccount(user);
    const acctId = effectiveAccountId || user.id;
    if (role && role !== "owner" && role !== "admin") {
      return NextResponse.json({ error: "Only owners and admins can delete expenses" }, { status: 403 });
    }

    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");
    if (!id) return NextResponse.json({ error: "Expense id is required" }, { status: 400 });

    const db = admin();
    const { error } = await db
      .from("merchant_expenses")
      .delete()
      .eq("id", id)
      .eq("account_id", acctId);

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ success: true });
  } catch (err) {
    console.error("[PROFITABILITY DELETE] Error:", err?.message);
    return NextResponse.json({ error: "Failed to delete expense" }, { status: 500 });
  }
}
