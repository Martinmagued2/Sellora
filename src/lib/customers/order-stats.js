/**
 * Authoritative Customer Order Statistics Service (Single Source of Truth)
 *
 * Computes `total_orders`, `total_spent`, `last_order_at`, and `is_returning`
 * directly from authoritative `orders` rows for a (accountId, customerId) pair.
 *
 * Guarantees (Phase 6):
 *  - Counts ONLY confirmed/active completed-lifecycle orders:
 *      status IN ('confirmed', 'processing', 'shipped', 'delivered')
 *  - NEVER increments for draft, pending (unconfirmed/awaiting payment),
 *    abandoned, cancelled, or returned orders.
 *  - 100% idempotent against webhook retries, duplicate order events, or
 *    repeated status updates (recomputes from source-of-truth rows rather
 *    than blindly doing `total_orders + 1`).
 */

export const CONFIRMED_ORDER_STATUSES = new Set([
  "confirmed",
  "processing",
  "shipped",
  "delivered",
]);

/**
 * Determine whether a given order row counts toward customer purchase totals.
 */
export function isOrderCountable(order) {
  if (!order) return false;
  const status = String(order.status || "").trim().toLowerCase();
  return CONFIRMED_ORDER_STATUSES.has(status);
}

/**
 * Pure aggregation helper (used by both DB recompute and unit/integration tests).
 */
export function computeCustomerOrderAggregates(orders = []) {
  let totalOrders = 0;
  let totalSpent = 0;
  let lastOrderAt = null;

  for (const order of orders || []) {
    if (!isOrderCountable(order)) continue;
    totalOrders += 1;
    totalSpent += Number(order.total) || 0;
    if (order.created_at) {
      if (!lastOrderAt || new Date(order.created_at) > new Date(lastOrderAt)) {
        lastOrderAt = order.created_at;
      }
    }
  }

  return {
    total_orders: totalOrders,
    total_spent: Number(totalSpent.toFixed(2)),
    last_order_at: lastOrderAt,
    is_returning: totalOrders >= 1,
  };
}

/**
 * Recompute and persist authoritative customer purchase counters from `orders`.
 * Strictly scoped to (accountId, customerId). Safe & idempotent on retries.
 */
export async function recomputeCustomerOrderStats(supabase, accountId, customerId, extraContactUpdates = {}) {
  if (!supabase || !accountId || !customerId) {
    return { success: false, error: "supabase, accountId, and customerId are required" };
  }

  try {
    const { data: orders, error: fetchErr } = await supabase
      .from("orders")
      .select("id, status, total, created_at")
      .eq("account_id", accountId)
      .eq("customer_id", customerId);

    if (fetchErr) {
      return { success: false, error: fetchErr.message };
    }

    const aggregates = computeCustomerOrderAggregates(orders || []);
    const updates = {
      ...extraContactUpdates,
      total_orders: aggregates.total_orders,
      total_spent: aggregates.total_spent,
      is_returning: aggregates.is_returning,
      last_active_at: new Date().toISOString(),
    };
    if (aggregates.last_order_at) {
      updates.last_order_at = aggregates.last_order_at;
    }

    const { error: updateErr } = await supabase
      .from("customers")
      .update(updates)
      .eq("id", customerId)
      .eq("account_id", accountId);

    if (updateErr) {
      return { success: false, error: updateErr.message };
    }

    return { success: true, ...aggregates };
  } catch (err) {
    return { success: false, error: err?.message || "Failed to recompute customer order stats" };
  }
}
