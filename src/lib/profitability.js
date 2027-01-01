import { isOrderCountable } from "@/lib/customers/order-stats";

/**
 * Pure profitability calculator (True Net Profit: Revenue - COGS - Expenses).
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
