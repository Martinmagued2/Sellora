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
import { isOrderCountable } from "@/lib/customers/order-stats";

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

/**
 * Pure profitability calculator (exported for deterministic unit testing).
 */
export function computeProfitabilityMetrics({ orders = [], products = [], expenses = [] }) {
  const productCostById = new Map();
  const productCostByName = new Map();
  for (const p of products) {
    const cost = Number(p?.cost_price || 0);
    if (p?.id) productCostById.set(p.id, cost);
    if (p?.name) productCostByName.set(String(p.name).toLowerCase(), cost);
  }

  let grossRevenue = 0;
  let totalCogs = 0;
  let totalShippingCollected = 0;
  let countableOrdersCount = 0;
  let cancelledReturnedCount = 0;
  let lostOrderRevenue = 0;
  const productBreakdownMap = new Map();

  for (const o of orders) {
    const status = String(o?.status || "").toLowerCase();
    const orderTotal = Number(o?.total || 0);

    if (["cancelled", "returned"].includes(status)) {
      cancelledReturnedCount += 1;
      lostOrderRevenue += orderTotal;
      continue;
    }
    if (!isOrderCountable(o)) continue;

    countableOrdersCount += 1;
    grossRevenue += orderTotal;
    totalShippingCollected += Number(o?.shipping_cost || 0);

    const items = Array.isArray(o?.items) ? o.items : [];
    for (const item of items) {
      const qty = Math.max(1, Number(item.quantity ?? item.qty ?? 1));
      const unitPrice = Number(item.price || 0);
      const unitCost =
        item.product_id && productCostById.has(item.product_id)
          ? productCostById.get(item.product_id)
          : productCostByName.get(String(item.name || "").toLowerCase()) || 0;

      const lineRevenue = unitPrice * qty;
      const lineCogs = unitCost * qty;
      totalCogs += lineCogs;

      const key = item.product_id || String(item.name || "Unknown").toLowerCase();
      const existing = productBreakdownMap.get(key) || {
        product_id: item.product_id || null,
        name: item.name || "Product",
        units_sold: 0,
        revenue: 0,
        cogs: 0,
        gross_profit: 0,
      };
      existing.units_sold += qty;
      existing.revenue += lineRevenue;
      existing.cogs += lineCogs;
      existing.gross_profit = existing.revenue - existing.cogs;
      productBreakdownMap.set(key, existing);
    }
  }

  let totalExpenses = 0;
  const expensesByCategory = {};
  for (const exp of expenses) {
    const amt = Number(exp?.amount || 0);
    const cat = exp?.category || "other";
    totalExpenses += amt;
    expensesByCategory[cat] = Number(((expensesByCategory[cat] || 0) + amt).toFixed(2));
  }

  const grossProfit = grossRevenue - totalCogs;
  const netProfit = grossProfit - totalExpenses;
  const netMarginPct = grossRevenue > 0 ? Number(((netProfit / grossRevenue) * 100).toFixed(1)) : 0;
  const grossMarginPct = grossRevenue > 0 ? Number(((grossProfit / grossRevenue) * 100).toFixed(1)) : 0;
  const totalEvaluated = countableOrdersCount + cancelledReturnedCount;
  const returnCancelRatePct =
    totalEvaluated > 0 ? Number(((cancelledReturnedCount / totalEvaluated) * 100).toFixed(1)) : 0;

  const productBreakdown = Array.from(productBreakdownMap.values())
    .map((p) => ({
      ...p,
      revenue: Number(p.revenue.toFixed(2)),
      cogs: Number(p.cogs.toFixed(2)),
      gross_profit: Number(p.gross_profit.toFixed(2)),
      margin_pct: p.revenue > 0 ? Number(((p.gross_profit / p.revenue) * 100).toFixed(1)) : 0,
    }))
    .sort((a, b) => b.gross_profit - a.gross_profit)
    .slice(0, 15);

  return {
    grossRevenue: Number(grossRevenue.toFixed(2)),
    totalCogs: Number(totalCogs.toFixed(2)),
    grossProfit: Number(grossProfit.toFixed(2)),
    grossMarginPct,
    totalExpenses: Number(totalExpenses.toFixed(2)),
    netProfit: Number(netProfit.toFixed(2)),
    netMarginPct,
    totalShippingCollected: Number(totalShippingCollected.toFixed(2)),
    countableOrdersCount,
    cancelledReturnedCount,
    lostOrderRevenue: Number(lostOrderRevenue.toFixed(2)),
    returnCancelRatePct,
    expensesByCategory,
    productBreakdown,
  };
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
