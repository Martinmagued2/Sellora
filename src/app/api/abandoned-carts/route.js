import { createClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { getAuthUser } from "@/lib/auth-helper";
import { canAccessAccount } from "@/lib/team-auth";

// Service role client (lazy-initialized)
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    _supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.SUPABASE_SERVICE_ROLE_KEY
    );
  }
  return _supabase;
}

/**
 * GET /api/abandoned-carts
 *
 * List abandoned carts for an account with optional filters.
 *
 * Query params:
 *   - account_id (required)
 *   - status: filter by status (abandoned, reminded, recovered, expired)
 *   - date_from: filter by abandoned_at >= date
 *   - date_to: filter by abandoned_at <= date
 *   - page: page number (default 1)
 *   - limit: items per page (default 50)
 */
export async function GET(request) {
  try {
    // SECURITY: Require auth + verify the user can access this account.
    // Without this, ANY anonymous user could read abandoned carts (which contain
    // customer names, emails, phones, and cart contents) by passing any account_id.
    const user = await getAuthUser(request);
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const accountId = searchParams.get("account_id");
    const status = searchParams.get("status");
    const dateFrom = searchParams.get("date_from");
    const dateTo = searchParams.get("date_to");
    const page = parseInt(searchParams.get("page") || "1", 10);
    const limit = parseInt(searchParams.get("limit") || "50", 10);

    if (!accountId) {
      return NextResponse.json({ error: "account_id is required" }, { status: 400 });
    }

    // SECURITY: Verify the user owns or is a team member of this account.
    const hasAccess = await canAccessAccount(user, accountId);
    if (!hasAccess) {
      return NextResponse.json({ error: "You do not have access to this account" }, { status: 403 });
    }

    const supabase = getSupabase();
    const offset = (page - 1) * limit;

    // Build query
    let query = supabase
      .from("abandoned_carts")
      .select(`
        *,
        customer:customers(id, name, email, phone, channel, platform_id),
        conversation:conversations(id, channel, status)
      `, { count: "exact" })
      .eq("account_id", accountId)
      .order("abandoned_at", { ascending: false })
      .range(offset, offset + limit - 1);

    if (status && status !== "all") {
      query = query.eq("status", status);
    }
    if (dateFrom) {
      query = query.gte("abandoned_at", dateFrom);
    }
    if (dateTo) {
      query = query.lte("abandoned_at", dateTo);
    }

    const { data: legacyCarts, error } = await query;

    if (error) {
      console.error("[ABANDONED-CARTS] Fetch error:", error);
      return NextResponse.json({ error: "Failed to fetch abandoned carts" }, { status: 500 });
    }

    // Also fetch live storefront & AI shopping carts from the `carts` table
    let liveCarts = [];
    try {
      const { data: rawStoreCarts } = await supabase
        .from("carts")
        .select(`
          id, account_id, customer_id, conversation_id, status, items, subtotal, discount, total, created_at, updated_at,
          customer:customers(id, name, email, phone, channel, platform_id),
          conversation:conversations(id, channel, status)
        `)
        .eq("account_id", accountId)
        .in("status", ["open", "converted", "abandoned"])
        .order("updated_at", { ascending: false })
        .limit(100);

      const legacyConvIds = new Set((legacyCarts || []).map((c) => c.conversation_id).filter(Boolean));
      const legacyIds = new Set((legacyCarts || []).map((c) => c.id));

      liveCarts = (rawStoreCarts || [])
        .filter((c) => {
          const items = Array.isArray(c.items) ? c.items : [];
          if (items.length === 0) return false;
          if (legacyIds.has(c.id)) return false;
          if (c.conversation_id && legacyConvIds.has(c.conversation_id)) return false;
          return true;
        })
        .map((c) => {
          const mappedStatus = c.status === "converted" ? "recovered" : "abandoned";
          const abandonedAt = c.updated_at || c.created_at;
          return {
            id: c.id,
            account_id: c.account_id,
            customer_id: c.customer_id,
            conversation_id: c.conversation_id,
            channel: c.conversation?.channel || "storefront",
            items: Array.isArray(c.items) ? c.items : [],
            cart_value: Number(c.total ?? c.subtotal ?? 0),
            status: mappedStatus,
            abandoned_at: abandonedAt,
            created_at: c.created_at,
            updated_at: c.updated_at,
            customer: c.customer || null,
            conversation: c.conversation || null,
            source: "storefront_cart",
          };
        });
    } catch (liveCartErr) {
      console.warn("[ABANDONED-CARTS] Live carts merge warning:", liveCartErr?.message);
    }

    // Apply status/date filters to merged live carts
    const filteredLiveCarts = liveCarts.filter((c) => {
      if (status && status !== "all" && c.status !== status) return false;
      if (dateFrom && c.abandoned_at && c.abandoned_at < dateFrom) return false;
      if (dateTo && c.abandoned_at && c.abandoned_at > dateTo) return false;
      return true;
    });

    const mergedCarts = [...(legacyCarts || []), ...filteredLiveCarts].sort(
      (a, b) => new Date(b.abandoned_at || b.created_at || 0).getTime() - new Date(a.abandoned_at || a.created_at || 0).getTime()
    );

    // Compute summary stats across both `abandoned_carts` and `carts`
    const { data: legacyStats } = await supabase
      .from("abandoned_carts")
      .select("status, cart_value")
      .eq("account_id", accountId);

    const allStats = [
      ...(legacyStats || []),
      ...liveCarts.map((c) => ({ status: c.status, cart_value: c.cart_value })),
    ];

    const totalAbandonedValue = allStats
      .filter((s) => s.status === "abandoned" || s.status === "reminded")
      .reduce((sum, s) => sum + (parseFloat(s.cart_value) || 0), 0);

    const totalRecoveredValue = allStats
      .filter((s) => s.status === "recovered")
      .reduce((sum, s) => sum + (parseFloat(s.cart_value) || 0), 0);

    const activeCarts = allStats.filter((s) => s.status === "abandoned" || s.status === "reminded").length;
    const recoveredCarts = allStats.filter((s) => s.status === "recovered").length;
    const totalCarts = allStats.length;
    const recoveryRate = totalCarts > 0 ? Math.round((recoveredCarts / totalCarts) * 100) : 0;

    return NextResponse.json({
      carts: mergedCarts.slice(0, limit),
      total: mergedCarts.length,
      page,
      limit,
      stats: {
        totalAbandonedValue,
        totalRecoveredValue,
        activeCarts,
        recoveredCarts,
        totalCarts,
        recoveryRate,
      },
    });
  } catch (err) {
    console.error("[ABANDONED-CARTS] Error:", err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
