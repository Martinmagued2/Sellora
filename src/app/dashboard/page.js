"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import {
  ShoppingBag, Users, MessageCircle, Bot,
  Clock, Target, DollarSign, Activity, Check, ArrowRight, Package, Filter,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { useEffectiveAccount } from "@/lib/account-context";
import { useLanguage } from "@/lib/i18n/LanguageContext";
import { formatCurrency } from "@/lib/format";
import InventoryAlerts from "@/app/dashboard/components/InventoryAlerts";
import AICommandCenter from "@/app/dashboard/components/AICommandCenter";
import OnboardingChecklist from "@/app/dashboard/components/OnboardingChecklist";
import AnimatedStatCard from "@/app/dashboard/components/AnimatedStatCard";
import SmartGreeting from "@/app/dashboard/components/SmartGreeting";
import MilestoneTracker from "@/app/dashboard/components/MilestoneTracker";
import LiveActivityFeed from "@/app/dashboard/components/LiveActivityFeed";
import QuickStatsBar from "@/app/dashboard/components/QuickStatsBar";
import { DashboardSkeleton } from "@/components/SkeletonLoader";

export default function DashboardHome() {
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [user, setUser] = useState(null);
  const [dateRange, setDateRange] = useState("30d");
  const [channelFilter, setChannelFilter] = useState("all");
  const router = useRouter();
  const { effectiveAccountId, role } = useEffectiveAccount();
  const { lang, t } = useLanguage();

  useEffect(() => {
    if (!effectiveAccountId) return;
    let cancelled = false;

    const fetchStats = async () => {
      const supabase = createClient();
      const { data: { user: authUser } } = await supabase.auth.getUser();
      if (!authUser || cancelled) return;
      setUser(authUser);

      const acctId = effectiveAccountId;
      const isAgent = role === "agent";

      let sinceIso = null;
      if (dateRange === "7d") sinceIso = new Date(Date.now() - 7 * 86400000).toISOString();
      else if (dateRange === "30d") sinceIso = new Date(Date.now() - 30 * 86400000).toISOString();
      else if (dateRange === "90d") sinceIso = new Date(Date.now() - 90 * 86400000).toISOString();

      const { data: acctData } = await supabase
        .from("accounts")
        .select("currency")
        .eq("id", acctId)
        .maybeSingle();
      const currency = acctData?.currency || "EGP";

      let convsQuery = supabase
        .from("conversations")
        .select("id, status, channel, converted, created_at, assigned_to")
        .eq("account_id", acctId);
      if (isAgent) convsQuery = convsQuery.eq("assigned_to", authUser.id);
      if (sinceIso) convsQuery = convsQuery.gte("created_at", sinceIso);
      if (channelFilter !== "all") convsQuery = convsQuery.eq("channel", channelFilter);

      const { data: userConvs } = await convsQuery;
      const conversations = userConvs || [];
      const convIds = conversations.map((c) => c.id);

      let customersCountQuery = supabase
        .from("customers")
        .select("id", { count: "exact", head: true })
        .eq("account_id", acctId);
      if (isAgent) customersCountQuery = customersCountQuery.eq("assigned_to", authUser.id);
      if (sinceIso) customersCountQuery = customersCountQuery.gte("created_at", sinceIso);

      let ordersQuery = supabase
        .from("orders")
        .select("id, total, payment_status, created_at, status, items, channel")
        .eq("account_id", acctId);
      if (sinceIso) ordersQuery = ordersQuery.gte("created_at", sinceIso);
      if (channelFilter !== "all") ordersQuery = ordersQuery.eq("channel", channelFilter);
      if (isAgent) {
        const assignedCusts = await supabase
          .from("customers")
          .select("id")
          .eq("account_id", acctId)
          .eq("assigned_to", authUser.id);
        ordersQuery = ordersQuery.in("customer_id", assignedCusts.data?.map((c) => c.id) || []);
      }

      const [
        ordersRes, customersRes, messagesRes,
        aiMsgRes, recentOrdersRes, topCustomersRes, responseTimesRes,
      ] = await Promise.all([
        ordersQuery,
        customersCountQuery,
        convIds.length > 0
          ? supabase.from("messages").select("id", { count: "exact", head: true }).in("conversation_id", convIds)
          : Promise.resolve({ count: 0 }),
        convIds.length > 0
          ? supabase.from("messages").select("id", { count: "exact", head: true }).eq("is_ai", true).in("conversation_id", convIds)
          : Promise.resolve({ count: 0 }),
        supabase.from("orders").select("*, customer:customers(name)").eq("account_id", acctId).order("created_at", { ascending: false }).limit(5),
        isAgent
          ? supabase.from("customers").select("name, total_orders, total_spent, channel, platform").eq("account_id", acctId).eq("assigned_to", authUser.id).order("total_spent", { ascending: false }).limit(5)
          : supabase.from("customers").select("name, total_orders, total_spent, channel, platform").eq("account_id", acctId).order("total_spent", { ascending: false }).limit(5),
        convIds.length > 0
          ? supabase.from("messages").select("response_time_seconds").in("conversation_id", convIds).not("response_time_seconds", "is", null).limit(100)
          : Promise.resolve({ data: [] }),
      ]);

      if (cancelled) return;

      const convertedCount = conversations.filter((c) => c.converted).length;
      const activeConvsCount = conversations.filter((c) => ["new", "open", "in_progress"].includes(c.status)).length;
      const orders = ordersRes.data || [];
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

      setStats({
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
      });
      setLoading(false);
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

  return (
    <>
      <OnboardingChecklist />
      <MilestoneTracker stats={stats} />
      <SmartGreeting user={user} stats={stats} />

      {/* Working Filters Bar */}
      <div style={{
        display: "flex", alignItems: "center", justifyContent: "space-between",
        flexWrap: "wrap", gap: 12, marginBottom: "var(--space-lg)",
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, color: "var(--text-tertiary)" }}>
          <Filter size={14} />
          <span>{t("dashboard.overview", "Business Command Center")}</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <select
            className="form-input"
            value={dateRange}
            onChange={(e) => setDateRange(e.target.value)}
            style={{ width: "auto", padding: "6px 12px", fontSize: 12 }}
            aria-label="Date range filter"
          >
            <option value="7d">Last 7 days</option>
            <option value="30d">Last 30 days</option>
            <option value="90d">Last 90 days</option>
            <option value="all">All time</option>
          </select>
          <select
            className="form-input"
            value={channelFilter}
            onChange={(e) => setChannelFilter(e.target.value)}
            style={{ width: "auto", padding: "6px 12px", fontSize: 12 }}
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
      {stats.totalMessages > 0 && <QuickStatsBar stats={stats} />}

      {stats.totalMessages === 0 && stats.totalOrders === 0 && dateRange === "all" && channelFilter === "all" ? (
        <div style={{ marginTop: "var(--space-xl)" }}>
          <div style={{ textAlign: "center", marginBottom: "var(--space-xl)" }}>
            <img src="/logo.png" alt="Sellora" style={{ width: 48, height: 48, borderRadius: 12, margin: "0 auto var(--space-md)" }} />
            <h1 style={{ fontSize: "var(--font-size-3xl)", fontWeight: 800, marginBottom: "var(--space-xs)" }}>Welcome to Sellora</h1>
            <p style={{ color: "var(--text-tertiary)" }}>Your workspace is ready. Complete these steps to start automating sales.</p>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-md)", background: "var(--bg-card)", padding: "var(--space-xl)", borderRadius: 16, border: "1px solid var(--border-subtle)" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "var(--space-md)", paddingBottom: "var(--space-md)", borderBottom: "1px solid var(--border-subtle)" }}>
              <div style={{ width: 32, height: 32, borderRadius: "50%", background: "rgba(16, 185, 129, 0.12)", color: "var(--accent-green)", display: "flex", alignItems: "center", justifyContent: "center" }}><Check size={16} /></div>
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 600 }}>Create your workspace</div>
                <div style={{ fontSize: 12, color: "var(--text-tertiary)" }}>Account active and secured.</div>
              </div>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: "var(--space-md)", paddingBottom: "var(--space-md)", borderBottom: "1px solid var(--border-subtle)" }}>
              <div style={{ width: 32, height: 32, border: "1px solid var(--border-medium)", borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-tertiary)", fontSize: 13 }}>2</div>
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 600 }}>Connect a messaging channel</div>
                <div style={{ fontSize: 12, color: "var(--text-tertiary)" }}>Link WhatsApp, Instagram, Facebook Messenger, or Telegram.</div>
              </div>
              <button className="btn btn-secondary btn-sm" onClick={() => router.push("/dashboard/settings?tab=channels")}>Connect</button>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: "var(--space-md)", paddingBottom: "var(--space-md)", borderBottom: "1px solid var(--border-subtle)" }}>
              <div style={{ width: 32, height: 32, border: "1px solid var(--border-medium)", borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-tertiary)", fontSize: 13 }}>3</div>
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 600 }}>Add your product catalog</div>
                <div style={{ fontSize: 12, color: "var(--text-tertiary)" }}>Ground your AI sales agent in real prices and stock.</div>
              </div>
              <button className="btn btn-secondary btn-sm" onClick={() => router.push("/dashboard/products")}>Add Products</button>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: "var(--space-md)" }}>
              <div style={{ width: 32, height: 32, border: "1px solid var(--border-medium)", borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-tertiary)", fontSize: 13 }}>4</div>
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 600 }}>Test your AI agent or open Unified Inbox</div>
                <div style={{ fontSize: 12, color: "var(--text-tertiary)" }}>Simulate a customer order before going live.</div>
              </div>
              <button className="btn btn-primary btn-sm" onClick={() => router.push("/dashboard/conversations")}>Go to Inbox <ArrowRight size={14} /></button>
            </div>
          </div>
        </div>
      ) : (
        <>
          {/* Key Metrics Row */}
          <div className="stats-grid" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(175px, 1fr))", gap: "var(--space-md)", marginBottom: "var(--space-lg)" }}>
            <div>
              <AnimatedStatCard
                label="Paid Revenue"
                value={stats.revenue}
                formatFn={(v) => formatCurrency(v, stats.currency, lang)}
                icon={DollarSign}
                color="#10B981"
              />
              {stats.pendingRevenue > 0 && (
                <div style={{ fontSize: "var(--font-size-xs)", color: "var(--accent-orange)", marginTop: 4 }}>
                  +{formatCurrency(stats.pendingRevenue, stats.currency, lang)} pending
                </div>
              )}
            </div>

            <AnimatedStatCard
              label="Total Orders"
              value={stats.totalOrders}
              icon={ShoppingBag}
              color="#6366F1"
            />

            <AnimatedStatCard
              label="New Customers"
              value={stats.totalCustomers}
              icon={Users}
              color="#38BDF8"
            />

            <AnimatedStatCard
              label="Active Chats"
              value={stats.activeConversations}
              icon={Activity}
              color="#F59E0B"
            />

            <AnimatedStatCard
              label="Conversion Rate"
              value={stats.conversionRate}
              formatFn={(v) => `${v}%`}
              icon={Target}
              color="#818CF8"
            />

            <AnimatedStatCard
              label="Avg Response"
              value={stats.avgResponseTime}
              formatFn={(v) => (v > 0 ? formatResponseTime(v) : "—")}
              icon={Clock}
              color="#06B6D4"
            />

            <AnimatedStatCard
              label="AI Resolution"
              value={stats.aiPct}
              formatFn={(v) => `${v}%`}
              icon={Bot}
              color="#10B981"
            />
          </div>

          <InventoryAlerts />

          <div style={{ marginBottom: "var(--space-xl)" }}>
            <LiveActivityFeed limit={8} />
          </div>

          {/* Middle Row: Order Pipeline + Channel Performance + Popular Products */}
          <div className="dashboard-grid" style={{ marginTop: "var(--space-lg)" }}>
            <div className="dashboard-panel">
              <div className="dashboard-panel-header"><h3>Order Pipeline</h3></div>
              <div className="dashboard-panel-body" style={{ padding: "var(--space-lg)" }}>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "var(--space-sm)" }}>
                  {Object.entries(stats.ordersByStatus).map(([status, count]) => (
                    <div key={status} style={{ textAlign: "center", padding: "var(--space-md)", background: "var(--bg-glass)", borderRadius: 12, border: "1px solid var(--border-subtle)" }}>
                      <div style={{ fontSize: "var(--font-size-2xl)", fontWeight: 800, color: statusColors[status] }}>{count}</div>
                      <div style={{ fontSize: 11, color: "var(--text-tertiary)", textTransform: "capitalize", marginTop: 2 }}>{status}</div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="dashboard-panel">
              <div className="dashboard-panel-header"><h3>Channel Performance</h3></div>
              <div className="dashboard-panel-body" style={{ padding: "var(--space-lg)" }}>
                {[
                  { name: "WhatsApp", count: stats.waCount, color: "#10B981" },
                  { name: "Instagram", count: stats.igCount, color: "#E1306C" },
                  { name: "Facebook", count: stats.fbCount, color: "#3B82F6" },
                  { name: "Telegram", count: stats.tgCount, color: "#06B6D4" },
                ].map((ch, i) => {
                  const pct = stats.totalConversations > 0 ? Math.round((ch.count / stats.totalConversations) * 100) : 0;
                  return (
                    <div key={ch.name} style={{ marginBottom: i < 3 ? "var(--space-md)" : 0 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
                        <span style={{ fontWeight: 600, fontSize: "var(--font-size-sm)" }}>{ch.name}</span>
                        <span style={{ fontSize: "var(--font-size-sm)", color: "var(--text-tertiary)" }}>{ch.count} ({pct}%)</span>
                      </div>
                      <div style={{ height: 6, borderRadius: 3, background: "var(--bg-glass)" }}>
                        <div style={{ height: "100%", borderRadius: 3, width: `${pct}%`, background: ch.color, transition: "width 0.5s ease" }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Popular Products */}
          {stats.popularProducts.length > 0 && (
            <div className="dashboard-panel" style={{ marginTop: "var(--space-lg)" }}>
              <div className="dashboard-panel-header">
                <h3 style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <Package size={16} style={{ color: "var(--accent-primary-light)" }} /> Popular Products
                </h3>
              </div>
              <div className="dashboard-panel-body" style={{ padding: "var(--space-md)" }}>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12 }}>
                  {stats.popularProducts.map((p, idx) => (
                    <div key={idx} style={{ padding: 12, borderRadius: 12, background: "var(--bg-glass)", border: "1px solid var(--border-subtle)" }}>
                      <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 4 }}>{p.name}</div>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, color: "var(--text-tertiary)" }}>
                        <span>{p.units} sold</span>
                        <strong style={{ color: "var(--accent-green)" }}>{formatCurrency(p.revenue, stats.currency, lang)}</strong>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Bottom Row: Recent Orders + Top Customers */}
          <div className="dashboard-grid" style={{ marginTop: "var(--space-lg)" }}>
            <div className="dashboard-panel">
              <div className="dashboard-panel-header"><h3>Recent Orders</h3></div>
              <div className="dashboard-panel-body" style={{ padding: 0 }}>
                <div className="table-scroll-wrapper">
                  <table className="data-table">
                    <thead><tr><th>Order</th><th>Customer</th><th>Total</th><th>Status</th></tr></thead>
                    <tbody>
                      {stats.recentOrders.map((order) => (
                        <tr key={order.id}>
                          <td style={{ fontWeight: 600, color: "var(--accent-primary-light)" }}>{order.order_number}</td>
                          <td>{order.customer?.name || "Unknown"}</td>
                          <td style={{ fontWeight: 700 }}>{formatCurrency(order.total, order.currency || stats.currency, lang)}</td>
                          <td>
                            <span style={{
                              padding: "3px 10px", borderRadius: 20, fontSize: 10, fontWeight: 600,
                              background: `${statusColors[order.status] || "#6366F1"}22`, color: statusColors[order.status] || "#6366F1",
                            }}>
                              {order.status?.charAt(0).toUpperCase() + order.status?.slice(1)}
                            </span>
                          </td>
                        </tr>
                      ))}
                      {stats.recentOrders.length === 0 && (
                        <tr><td colSpan="4" style={{ textAlign: "center", padding: "var(--space-xl)", color: "var(--text-tertiary)" }}>No orders yet</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            <div className="dashboard-panel">
              <div className="dashboard-panel-header"><h3>Top Customers</h3></div>
              <div className="dashboard-panel-body" style={{ padding: "var(--space-md)" }}>
                {stats.topCustomers.map((c, i) => (
                  <div key={i} style={{
                    display: "flex", alignItems: "center", gap: "var(--space-md)", padding: "var(--space-sm) var(--space-md)",
                    borderRadius: 12, marginBottom: 4,
                    background: i === 0 ? "rgba(99, 102, 241, 0.08)" : "transparent",
                    border: i === 0 ? "1px solid rgba(99, 102, 241, 0.2)" : "1px solid transparent",
                  }}>
                    <div style={{
                      width: 32, height: 32, borderRadius: "50%", background: i === 0 ? "var(--accent-gradient)" : "var(--bg-glass)",
                      display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 700, flexShrink: 0,
                      color: i === 0 ? "#fff" : "var(--text-secondary)",
                      border: i > 0 ? "1px solid var(--border-subtle)" : "none",
                    }}>
                      {i + 1}
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 600, fontSize: "var(--font-size-sm)" }}>{c.name}</div>
                      <div style={{ fontSize: 11, color: "var(--text-tertiary)" }}>{c.total_orders || 0} orders · {c.platform || c.channel}</div>
                    </div>
                    <div style={{ fontWeight: 800, color: "var(--accent-green)", fontSize: "var(--font-size-sm)" }}>
                      {formatCurrency(c.total_spent, stats.currency, lang)}
                    </div>
                  </div>
                ))}
                {stats.topCustomers.length === 0 && (
                  <p style={{ textAlign: "center", color: "var(--text-tertiary)", padding: "var(--space-xl)" }}>No customers yet</p>
                )}
              </div>
            </div>
          </div>
        </>
      )}
    </>
  );
}
