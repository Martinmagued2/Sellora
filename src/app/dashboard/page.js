"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { Check, ArrowRight } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { useEffectiveAccount } from "@/lib/account-context";
import { useLanguage } from "@/lib/i18n/LanguageContext";
import { formatCurrency } from "@/lib/format";
import InventoryAlerts from "@/app/dashboard/components/InventoryAlerts";
import AICommandCenter from "@/app/dashboard/components/AICommandCenter";
import OnboardingChecklist from "@/app/dashboard/components/OnboardingChecklist";
import MilestoneTracker from "@/app/dashboard/components/MilestoneTracker";
import LiveActivityFeed from "@/app/dashboard/components/LiveActivityFeed";
import { DashboardSkeleton } from "@/components/SkeletonLoader";

export default function DashboardHome() {
  const [dateRange, setDateRange] = useState("30d");
  const [channelFilter, setChannelFilter] = useState("all");
  const router = useRouter();
  const { effectiveAccountId, role, user, account } = useEffectiveAccount();
  const { lang, t } = useLanguage();

  const cacheKey = effectiveAccountId
    ? `sellora_dash_stats_v1_${effectiveAccountId}_${dateRange}_${channelFilter}`
    : null;

  const [stats, setStats] = useState(() => {
    if (typeof window === "undefined" || !cacheKey) return null;
    try {
      const raw = window.sessionStorage.getItem(cacheKey);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed?.ts && Date.now() - parsed.ts < 3 * 60 * 1000 ? parsed.stats : null;
    } catch {
      return null;
    }
  });
  const [loading, setLoading] = useState(!stats);

  useEffect(() => {
    if (!effectiveAccountId) return;
    let cancelled = false;

    const fetchStats = async () => {
      // Instant stale-while-revalidate hydration on filter/account switch
      if (typeof window !== "undefined" && cacheKey) {
        try {
          const raw = window.sessionStorage.getItem(cacheKey);
          if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed?.ts && Date.now() - parsed.ts < 3 * 60 * 1000 && parsed.stats) {
              await Promise.resolve();
              if (!cancelled) {
                setStats(parsed.stats);
                setLoading(false);
              }
            }
          }
        } catch {
          // ignore
        }
      }
      const supabase = createClient();
      const acctId = effectiveAccountId;
      const isAgent = role === "agent";
      const authUserId = user?.id || acctId;

      let sinceIso = null;
      if (dateRange === "7d") sinceIso = new Date(Date.now() - 7 * 86400000).toISOString();
      else if (dateRange === "30d") sinceIso = new Date(Date.now() - 30 * 86400000).toISOString();
      else if (dateRange === "90d") sinceIso = new Date(Date.now() - 90 * 86400000).toISOString();

      let convsQuery = supabase
        .from("conversations")
        .select("id, status, channel, converted, created_at, assigned_to")
        .eq("account_id", acctId);
      if (isAgent) convsQuery = convsQuery.eq("assigned_to", authUserId);
      if (sinceIso) convsQuery = convsQuery.gte("created_at", sinceIso);
      if (channelFilter !== "all") convsQuery = convsQuery.eq("channel", channelFilter);

      let customersCountQuery = supabase
        .from("customers")
        .select("id", { count: "exact", head: true })
        .eq("account_id", acctId);
      if (isAgent) customersCountQuery = customersCountQuery.eq("assigned_to", authUserId);
      if (sinceIso) customersCountQuery = customersCountQuery.gte("created_at", sinceIso);

      let ordersQuery = supabase
        .from("orders")
        .select("id, total, payment_status, created_at, status, items, channel, customer_id")
        .eq("account_id", acctId);
      if (sinceIso) ordersQuery = ordersQuery.gte("created_at", sinceIso);
      if (channelFilter !== "all") ordersQuery = ordersQuery.eq("channel", channelFilter);

      let messagesCountQuery = supabase
        .from("messages")
        .select("id", { count: "exact", head: true })
        .eq("account_id", acctId);
      if (sinceIso) messagesCountQuery = messagesCountQuery.gte("created_at", sinceIso);

      let aiMessagesCountQuery = supabase
        .from("messages")
        .select("id", { count: "exact", head: true })
        .eq("account_id", acctId)
        .eq("is_ai", true);
      if (sinceIso) aiMessagesCountQuery = aiMessagesCountQuery.gte("created_at", sinceIso);

      let responseTimesQuery = supabase
        .from("messages")
        .select("response_time_seconds")
        .eq("account_id", acctId)
        .not("response_time_seconds", "is", null)
        .order("created_at", { ascending: false })
        .limit(100);
      if (sinceIso) responseTimesQuery = responseTimesQuery.gte("created_at", sinceIso);

      // Single parallel Promise.all — eliminates 4 sequential network waterfalls!
      const [
        convsRes,
        ordersRes,
        customersRes,
        messagesRes,
        aiMsgRes,
        recentOrdersRes,
        topCustomersRes,
        responseTimesRes,
        assignedCustsRes,
      ] = await Promise.all([
        convsQuery,
        ordersQuery,
        customersCountQuery,
        messagesCountQuery,
        aiMessagesCountQuery,
        supabase
          .from("orders")
          .select("*, customer:customers(name)")
          .eq("account_id", acctId)
          .order("created_at", { ascending: false })
          .limit(5),
        isAgent
          ? supabase
              .from("customers")
              .select("name, total_orders, total_spent, channel, platform")
              .eq("account_id", acctId)
              .eq("assigned_to", authUserId)
              .order("total_spent", { ascending: false })
              .limit(5)
          : supabase
              .from("customers")
              .select("name, total_orders, total_spent, channel, platform")
              .eq("account_id", acctId)
              .order("total_spent", { ascending: false })
              .limit(5),
        responseTimesQuery,
        isAgent
          ? supabase.from("customers").select("id").eq("account_id", acctId).eq("assigned_to", authUserId)
          : Promise.resolve({ data: null }),
      ]);

      if (cancelled) return;

      const currency = account?.currency || "EGP";
      const conversations = convsRes.data || [];
      let orders = ordersRes.data || [];
      if (isAgent && Array.isArray(assignedCustsRes?.data)) {
        const assignedIds = new Set(assignedCustsRes.data.map((c) => c.id));
        orders = orders.filter((o) => assignedIds.has(o.customer_id));
      }

      const convertedCount = conversations.filter((c) => c.converted).length;
      const activeConvsCount = conversations.filter((c) => ["new", "open", "in_progress"].includes(c.status)).length;
      const totalMessages = messagesRes.count || 0;
      const aiMessages = aiMsgRes.count || 0;
      const totalConvs = conversations.length;

      const revenue = orders.filter((o) => o.payment_status === "paid").reduce((sum, o) => sum + (Number(o.total) || 0), 0);
      const pendingRevenue = orders.filter((o) => o.payment_status !== "paid" && o.status !== "cancelled").reduce((sum, o) => sum + (Number(o.total) || 0), 0);
      const conversionRate = totalConvs > 0 ? Math.round((convertedCount / totalConvs) * 100) : 0;

      const responseTimes = (responseTimesRes.data || []).map((r) => r.response_time_seconds).filter(Boolean);
      const avgResponseTime = responseTimes.length > 0
        ? Math.round(responseTimes.reduce((a, b) => a + b, 0) / responseTimes.length)
        : 0;

      // Channel distribution
      const igCount = conversations.filter((c) => c.channel === "instagram").length;
      const fbCount = conversations.filter((c) => c.channel === "facebook").length;
      const waCount = conversations.filter((c) => c.channel === "whatsapp").length;
      const tgCount = conversations.filter((c) => c.channel === "telegram").length;

      // Popular products from real order items
      const productSales = new Map();
      for (const order of orders) {
        if (order.status === "cancelled" || !Array.isArray(order.items)) continue;
        for (const item of order.items) {
          const key = item.name || "Unnamed Product";
          const existing = productSales.get(key) || { name: key, units: 0, revenue: 0 };
          const qty = Number(item.quantity) || 1;
          existing.units += qty;
          existing.revenue += (Number(item.price) || 0) * qty;
          productSales.set(key, existing);
        }
      }
      const popularProducts = Array.from(productSales.values())
        .sort((a, b) => b.revenue - a.revenue)
        .slice(0, 5);

      const aiPct = totalMessages > 0 ? Math.round((aiMessages / totalMessages) * 100) : 0;

      const ordersByStatus = {
        pending: orders.filter((o) => o.status === "pending").length,
        confirmed: orders.filter((o) => o.status === "confirmed").length,
        shipped: orders.filter((o) => o.status === "shipped").length,
        delivered: orders.filter((o) => o.status === "delivered").length,
      };

      const nextStats = {
        currency,
        revenue,
        pendingRevenue,
        totalOrders: orders.length,
        totalCustomers: customersRes.count || 0,
        totalConversations: totalConvs,
        activeConversations: activeConvsCount,
        totalMessages,
        aiMessages,
        aiPct,
        conversionRate,
        convertedCount,
        avgResponseTime,
        igCount, fbCount, waCount, tgCount,
        ordersByStatus,
        popularProducts,
        recentOrders: recentOrdersRes.data || [],
        topCustomers: topCustomersRes.data || [],
      };
      setStats(nextStats);
      setLoading(false);
      if (typeof window !== "undefined" && cacheKey) {
        try {
          window.sessionStorage.setItem(cacheKey, JSON.stringify({ stats: nextStats, ts: Date.now() }));
        } catch {
          // ignore
        }
      }
    };

    fetchStats();
    return () => { cancelled = true; };
  }, [effectiveAccountId, role, dateRange, channelFilter]);

  if (loading || !stats) {
    return <DashboardSkeleton />;
  }

  const formatResponseTime = (seconds) => {
    if (seconds < 60) return `${seconds}s`;
    if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
    return `${Math.round(seconds / 3600)}h`;
  };

  const statusColors = {
    pending: "var(--accent-orange)",
    confirmed: "var(--accent-primary-light)",
    shipped: "var(--accent-secondary)",
    delivered: "var(--accent-green)",
    cancelled: "var(--accent-red)",
  };

  const firstName =
    user?.user_metadata?.full_name?.split(" ")[0] ||
    user?.email?.split("@")[0] ||
    "there";
  const hour = new Date().getHours();
  const greetingPrefix =
    hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";

  const rangeOptions = [
    { id: "7d", label: "7D" },
    { id: "30d", label: "30D" },
    { id: "90d", label: "90D" },
    { id: "all", label: "All" },
  ];

  return (
    <>
      <OnboardingChecklist />
      <MilestoneTracker stats={stats} />

      {/* Editorial Workspace Header + Controls */}
      <div
        className="page-header"
        style={{
          display: "flex",
          alignItems: "flex-end",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 16,
          marginBottom: 22,
        }}
      >
        <div>
          <h1 style={{ margin: 0 }}>
            {greetingPrefix}, {firstName}
          </h1>
          <p style={{ color: "var(--text-tertiary)", fontSize: 13.5, marginTop: 4 }}>
            {stats.totalOrders > 0 || stats.totalConversations > 0
              ? `${stats.activeConversations} active chats · ${stats.totalOrders} orders in this window`
              : "Here is your store ledger. Connect a channel or add products to start receiving orders."}
          </p>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <div className="segmented-control" role="group" aria-label="Date range">
            {rangeOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setDateRange(opt.id)}
                className={`segmented-btn ${dateRange === opt.id ? "active" : ""}`}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <select
            className="form-input"
            value={channelFilter}
            onChange={(e) => setChannelFilter(e.target.value)}
            style={{ width: "auto", height: 32, padding: "0 10px", fontSize: 12.5 }}
            aria-label="Channel filter"
          >
            <option value="all">All channels</option>
            <option value="whatsapp">WhatsApp</option>
            <option value="instagram">Instagram</option>
            <option value="facebook">Facebook Messenger</option>
            <option value="telegram">Telegram</option>
          </select>
        </div>
      </div>

      {stats.totalMessages > 0 && <AICommandCenter />}

      {stats.totalMessages === 0 && stats.totalOrders === 0 && dateRange === "all" && channelFilter === "all" ? (
        <div className="dashboard-panel" style={{ maxWidth: 720, padding: "28px 32px", marginTop: 12 }}>
          <div style={{ marginBottom: 22 }}>
            <div style={{ fontSize: 16, fontWeight: 600, color: "var(--text-primary)", marginBottom: 4 }}>
              Set up your store workspace
            </div>
            <p style={{ fontSize: 13, color: "var(--text-tertiary)", margin: 0 }}>
              Complete these three steps so Sellora can reply to customers and book orders automatically.
            </p>
          </div>
          <div style={{ display: "flex", flexDirection: "column" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 14, padding: "14px 0", borderBottom: "1px solid var(--border-subtle)" }}>
              <div style={{ width: 26, height: 26, borderRadius: "50%", background: "rgba(16, 185, 129, 0.12)", color: "var(--accent-green)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                <Check size={14} />
              </div>
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 600, fontSize: 13.5 }}>Workspace created</div>
                <div style={{ fontSize: 12, color: "var(--text-tertiary)" }}>Your merchant account is active.</div>
              </div>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 14, padding: "14px 0", borderBottom: "1px solid var(--border-subtle)" }}>
              <div style={{ width: 26, height: 26, border: "1px solid var(--border-medium)", borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-tertiary)", fontSize: 12, flexShrink: 0 }}>2</div>
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 600, fontSize: 13.5 }}>Connect a messaging channel</div>
                <div style={{ fontSize: 12, color: "var(--text-tertiary)" }}>WhatsApp, Instagram, Facebook Messenger, or Telegram.</div>
              </div>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => router.push("/dashboard/settings?tab=channels")}>Connect</button>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 14, padding: "14px 0", borderBottom: "1px solid var(--border-subtle)" }}>
              <div style={{ width: 26, height: 26, border: "1px solid var(--border-medium)", borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-tertiary)", fontSize: 12, flexShrink: 0 }}>3</div>
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 600, fontSize: 13.5 }}>Add your product catalog</div>
                <div style={{ fontSize: 12, color: "var(--text-tertiary)" }}>Ground your AI agent in real prices, variants, and inventory.</div>
              </div>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => router.push("/dashboard/products")}>Add Products</button>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 14, paddingTop: 14 }}>
              <div style={{ width: 26, height: 26, border: "1px solid var(--border-medium)", borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-tertiary)", fontSize: 12, flexShrink: 0 }}>4</div>
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 600, fontSize: 13.5 }}>Open Unified Inbox</div>
                <div style={{ fontSize: 12, color: "var(--text-tertiary)" }}>Reply to customers or test your AI agent live.</div>
              </div>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => router.push("/dashboard/conversations")}>
                Go to Inbox <ArrowRight size={14} />
              </button>
            </div>
          </div>
        </div>
      ) : (
        <>
          {/* Unified Merchant Ledger Strip — Zero Rainbow Glows, Zero Orphan Cards */}
          <div className="ledger-strip">
            <div className="ledger-cell ledger-cell--hero">
              <div className="ledger-label">
                <span>Paid Revenue</span>
              </div>
              <div className="ledger-value">
                {formatCurrency(stats.revenue, stats.currency, lang)}
              </div>
              <div className="ledger-meta">
                {stats.pendingRevenue > 0
                  ? `+${formatCurrency(stats.pendingRevenue, stats.currency, lang)} awaiting payment`
                  : "All settled orders"}
              </div>
            </div>

            <div className="ledger-cell">
              <div className="ledger-label">Orders</div>
              <div className="ledger-value">{stats.totalOrders}</div>
              <div className="ledger-meta">{stats.conversionRate}% chat conversion</div>
            </div>

            <div className="ledger-cell">
              <div className="ledger-label">Active Chats</div>
              <div className="ledger-value">{stats.activeConversations}</div>
              <div className="ledger-meta">{stats.totalCustomers} customers</div>
            </div>

            <div className="ledger-cell">
              <div className="ledger-label">AI Resolution</div>
              <div className="ledger-value">{stats.aiPct}%</div>
              <div className="ledger-meta">
                {stats.avgResponseTime > 0
                  ? `${formatResponseTime(stats.avgResponseTime)} avg response`
                  : "No replies yet"}
              </div>
            </div>

            <div className="ledger-cell">
              <div className="ledger-label">Delivered</div>
              <div className="ledger-value">{stats.ordersByStatus.delivered || 0}</div>
              <div className="ledger-meta">
                {stats.ordersByStatus.pending || 0} pending · {stats.ordersByStatus.shipped || 0} in transit
              </div>
            </div>
          </div>

          <InventoryAlerts />

          {/* Asymmetric Operational Workspace Split */}
          <div className="workspace-split">
            {/* Primary Column: Orders Ledger + Pipeline + Popular Products */}
            <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
              {/* Recent Orders */}
              <div className="dashboard-panel" style={{ overflow: "hidden" }}>
                <div className="dashboard-panel-header" style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <h3>Recent Orders</h3>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => router.push("/dashboard/orders")}
                    style={{ fontSize: 12, color: "var(--text-tertiary)" }}
                  >
                    View all <ArrowRight size={13} />
                  </button>
                </div>
                <div className="table-scroll-wrapper">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Order</th>
                        <th>Customer</th>
                        <th style={{ textAlign: "right" }}>Total</th>
                        <th style={{ textAlign: "right" }}>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {stats.recentOrders.map((order) => (
                        <tr key={order.id} onClick={() => router.push("/dashboard/orders")} style={{ cursor: "pointer" }}>
                          <td style={{ fontWeight: 600, fontVariantNumeric: "tabular-nums" }}>{order.order_number}</td>
                          <td style={{ color: "var(--text-secondary)" }}>{order.customer?.name || "Unknown"}</td>
                          <td style={{ textAlign: "right", fontWeight: 600, fontVariantNumeric: "tabular-nums" }}>
                            {formatCurrency(order.total, order.currency || stats.currency, lang)}
                          </td>
                          <td style={{ textAlign: "right" }}>
                            <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--text-secondary)", textTransform: "capitalize" }}>
                              <span style={{ width: 6, height: 6, borderRadius: "50%", background: statusColors[order.status] || "#6366F1" }} />
                              {order.status}
                            </span>
                          </td>
                        </tr>
                      ))}
                      {stats.recentOrders.length === 0 && (
                        <tr>
                          <td colSpan="4" style={{ textAlign: "center", padding: "36px 20px", color: "var(--text-tertiary)", fontSize: 13 }}>
                            No orders in this period yet.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Order Pipeline */}
              <div className="dashboard-panel" style={{ overflow: "hidden" }}>
                <div className="dashboard-panel-header">
                  <h3>Fulfillment Pipeline</h3>
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)" }}>
                  {Object.entries(stats.ordersByStatus).map(([status, count], idx) => (
                    <div
                      key={status}
                      style={{
                        padding: "18px 20px",
                        borderInlineEnd: idx < 3 ? "1px solid var(--border-subtle)" : "none",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--text-tertiary)", textTransform: "capitalize", marginBottom: 6 }}>
                        <span style={{ width: 6, height: 6, borderRadius: "50%", background: statusColors[status] }} />
                        {status}
                      </div>
                      <div style={{ fontSize: 22, fontWeight: 600, fontVariantNumeric: "tabular-nums", color: "var(--text-primary)" }}>
                        {count}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Popular Products */}
              {stats.popularProducts.length > 0 && (
                <div className="dashboard-panel" style={{ overflow: "hidden" }}>
                  <div className="dashboard-panel-header" style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <h3>Top Products</h3>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => router.push("/dashboard/products")}
                      style={{ fontSize: 12, color: "var(--text-tertiary)" }}
                    >
                      Catalog <ArrowRight size={13} />
                    </button>
                  </div>
                  <div>
                    {stats.popularProducts.map((p, idx) => (
                      <div key={idx} className="quiet-list-row">
                        <div>
                          <div style={{ fontWeight: 500, fontSize: 13.5, color: "var(--text-primary)" }}>{p.name}</div>
                          <div style={{ fontSize: 12, color: "var(--text-tertiary)" }}>{p.units} units sold</div>
                        </div>
                        <div style={{ fontWeight: 600, fontSize: 13.5, fontVariantNumeric: "tabular-nums", color: "var(--text-primary)" }}>
                          {formatCurrency(p.revenue, stats.currency, lang)}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Context Rail: Channel Share + Top Customers + Activity */}
            <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
              {/* Channel Breakdown */}
              <div className="dashboard-panel">
                <div className="dashboard-panel-header" style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <h3>Channel Mix</h3>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => router.push("/dashboard/settings?tab=channels")}
                    style={{ fontSize: 12, color: "var(--text-tertiary)" }}
                  >
                    Manage
                  </button>
                </div>
                <div style={{ padding: "18px 20px", display: "flex", flexDirection: "column", gap: 14 }}>
                  {[
                    { name: "WhatsApp", count: stats.waCount, color: "#10B981" },
                    { name: "Instagram", count: stats.igCount, color: "#E1306C" },
                    { name: "Facebook", count: stats.fbCount, color: "#3B82F6" },
                    { name: "Telegram", count: stats.tgCount, color: "#0EA5E9" },
                  ].map((ch) => {
                    const pct = stats.totalConversations > 0 ? Math.round((ch.count / stats.totalConversations) * 100) : 0;
                    return (
                      <div key={ch.name}>
                        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13, marginBottom: 6 }}>
                          <span style={{ fontWeight: 500, color: "var(--text-primary)" }}>{ch.name}</span>
                          <span style={{ color: "var(--text-tertiary)", fontVariantNumeric: "tabular-nums" }}>
                            {ch.count} · {pct}%
                          </span>
                        </div>
                        <div style={{ height: 4, borderRadius: 2, background: "var(--bg-glass-hover)", overflow: "hidden" }}>
                          <div style={{ height: "100%", borderRadius: 2, width: `${pct}%`, background: ch.color, transition: "width 0.35s ease" }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Top Customers */}
              <div className="dashboard-panel" style={{ overflow: "hidden" }}>
                <div className="dashboard-panel-header" style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <h3>Top Customers</h3>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => router.push("/dashboard/customers")}
                    style={{ fontSize: 12, color: "var(--text-tertiary)" }}
                  >
                    CRM <ArrowRight size={13} />
                  </button>
                </div>
                <div>
                  {stats.topCustomers.map((c, i) => (
                    <div key={i} className="quiet-list-row">
                      <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                        <div
                          style={{
                            width: 28,
                            height: 28,
                            borderRadius: "50%",
                            background: "var(--bg-tertiary)",
                            border: "1px solid var(--border-subtle)",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            fontSize: 11.5,
                            fontWeight: 600,
                            color: "var(--text-secondary)",
                            flexShrink: 0,
                          }}
                        >
                          {(c.name || "?").charAt(0).toUpperCase()}
                        </div>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 500, fontSize: 13, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{c.name}</div>
                          <div style={{ fontSize: 11.5, color: "var(--text-tertiary)" }}>
                            {c.total_orders || 0} orders · {c.platform || c.channel || "direct"}
                          </div>
                        </div>
                      </div>
                      <div style={{ fontWeight: 600, fontSize: 13, fontVariantNumeric: "tabular-nums", color: "var(--text-primary)" }}>
                        {formatCurrency(c.total_spent, stats.currency, lang)}
                      </div>
                    </div>
                  ))}
                  {stats.topCustomers.length === 0 && (
                    <p style={{ textAlign: "center", color: "var(--text-tertiary)", padding: "28px 16px", fontSize: 13, margin: 0 }}>
                      No customers yet.
                    </p>
                  )}
                </div>
              </div>

              {/* Activity Feed */}
              <LiveActivityFeed limit={6} />
            </div>
          </div>
        </>
      )}
    </>
  );
}
