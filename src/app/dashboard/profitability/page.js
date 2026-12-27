"use client";

import { useState, useEffect, useCallback } from "react";
import {
  TrendingUp,
  TrendingDown,
  DollarSign,
  Plus,
  Trash2,
  Receipt,
  AlertTriangle,
  Package,
  Loader2,
} from "lucide-react";
import { useToast } from "../components/ToastProvider";

const CATEGORY_LABELS = {
  ads: "Meta / TikTok Ads",
  packaging: "Packaging & Boxes",
  shipping_loss: "Returned Shipping Loss",
  salaries: "Team & Salaries",
  rent: "Rent & Warehouse",
  software: "Tools & Subscriptions",
  other: "Other",
};

export default function ProfitabilityPage() {
  const toast = useToast();
  const [range, setRange] = useState("30d");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [data, setData] = useState(null);
  const [form, setForm] = useState({
    title: "",
    category: "ads",
    amount: "",
    expense_date: new Date().toISOString().slice(0, 10),
    notes: "",
  });

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/profitability?range=${encodeURIComponent(range)}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to load profitability");
      setData(json);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setLoading(false);
    }
  }, [range, toast]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      await Promise.resolve();
      if (!cancelled) await loadData();
    })();
    return () => {
      cancelled = true;
    };
  }, [loadData]);

  const handleAddExpense = async (e) => {
    e.preventDefault();
    if (!form.title.trim() || form.amount === "") {
      toast.error("Please enter an expense title and amount");
      return;
    }
    setSaving(true);
    try {
      const res = await fetch("/api/profitability", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: form.title.trim(),
          category: form.category,
          amount: Number(form.amount),
          expense_date: form.expense_date,
          notes: form.notes,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to save expense");
      toast.success("Expense recorded");
      setForm({
        title: "",
        category: "ads",
        amount: "",
        expense_date: new Date().toISOString().slice(0, 10),
        notes: "",
      });
      loadData();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteExpense = async (id) => {
    try {
      const res = await fetch(`/api/profitability?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!res.ok) {
        const json = await res.json();
        throw new Error(json.error || "Failed to delete expense");
      }
      toast.success("Expense removed");
      loadData();
    } catch (err) {
      toast.error(err.message);
    }
  };

  const currency = data?.currency || "EGP";
  const s = data?.summary || {
    grossRevenue: 0,
    totalCogs: 0,
    grossProfit: 0,
    grossMarginPct: 0,
    totalExpenses: 0,
    netProfit: 0,
    netMarginPct: 0,
    countableOrdersCount: 0,
    cancelledReturnedCount: 0,
    lostOrderRevenue: 0,
    returnCancelRatePct: 0,
    expensesByCategory: {},
    productBreakdown: [],
  };

  return (
    <>
      <div className="page-header">
        <div>
          <h1>Profit &amp; Expenses</h1>
          <p style={{ fontSize: "var(--font-size-sm)", color: "var(--text-secondary)", marginTop: 4 }}>
            True net profit after product COGS, ad spend, packaging, and COD return losses.
          </p>
        </div>
        <div className="page-header-actions">
          <div className="filter-tabs">
            {[
              { key: "7d", label: "7 Days" },
              { key: "30d", label: "30 Days" },
              { key: "90d", label: "90 Days" },
              { key: "all", label: "All Time" },
            ].map((r) => (
              <button
                key={r.key}
                className={`filter-tab ${range === r.key ? "active" : ""}`}
                onClick={() => setRange(r.key)}
              >
                {r.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {data?.migrationPending && (
        <div
          style={{
            padding: "var(--space-md)",
            marginBottom: "var(--space-lg)",
            borderRadius: "var(--radius-md)",
            background: "rgba(245, 158, 11, 0.12)",
            border: "1px solid rgba(245, 158, 11, 0.4)",
            color: "#fbbf24",
            fontSize: "var(--font-size-sm)",
            display: "flex",
            alignItems: "center",
            gap: 10,
          }}
        >
          <AlertTriangle size={16} />
          Run migration <code>088_egypt_commerce_growth_suite.sql</code> in Supabase SQL Editor to enable the expense ledger and product COGS.
        </div>
      )}

      {/* KPI Strip */}
      <div className="stats-grid" style={{ marginBottom: "var(--space-xl)" }}>
        <div className="stat-card">
          <div className="stat-label">Confirmed Revenue</div>
          <div className="stat-value">
            {s.grossRevenue.toLocaleString()} {currency}
          </div>
          <div className="stat-sub">{s.countableOrdersCount} confirmed/completed orders</div>
        </div>

        <div className="stat-card">
          <div className="stat-label">Product COGS</div>
          <div className="stat-value">
            {s.totalCogs.toLocaleString()} {currency}
          </div>
          <div className="stat-sub">Gross Margin: {s.grossMarginPct}%</div>
        </div>

        <div className="stat-card">
          <div className="stat-label">Ads &amp; Operating Expenses</div>
          <div className="stat-value">
            {s.totalExpenses.toLocaleString()} {currency}
          </div>
          <div className="stat-sub">{(data?.expenses || []).length} logged expense(s)</div>
        </div>

        <div className="stat-card">
          <div className="stat-label" style={{ display: "flex", alignItems: "center", gap: 6 }}>
            {s.netProfit >= 0 ? <TrendingUp size={14} color="#22c55e" /> : <TrendingDown size={14} color="#ef4444" />}
            True Net Profit
          </div>
          <div className="stat-value" style={{ color: s.netProfit >= 0 ? "#22c55e" : "#f87171" }}>
            {s.netProfit.toLocaleString()} {currency}
          </div>
          <div className="stat-sub">
            Net Margin: {s.netMarginPct}% · Cancel/Return: {s.returnCancelRatePct}%
          </div>
        </div>
      </div>

      {/* Add Expense + Expense Ledger */}
      <div style={{ display: "grid", gridTemplateColumns: "360px 1fr", gap: "var(--space-xl)", alignItems: "start" }}>
        <div className="dashboard-panel">
          <div className="dashboard-panel-header">
            <h3 style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <Plus size={16} /> Log Expense
            </h3>
          </div>
          <form onSubmit={handleAddExpense} className="dashboard-panel-body" style={{ padding: "var(--space-lg)", display: "flex", flexDirection: "column", gap: 12 }}>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label">Description</label>
              <input
                type="text"
                className="form-input"
                placeholder="e.g., Meta Ads Campaign — Shoes"
                value={form.title}
                onChange={(e) => setForm((p) => ({ ...p, title: e.target.value }))}
                required
              />
            </div>

            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label">Category</label>
              <select
                className="form-input"
                value={form.category}
                onChange={(e) => setForm((p) => ({ ...p, category: e.target.value }))}
              >
                {Object.entries(CATEGORY_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">Amount ({currency})</label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  className="form-input"
                  placeholder="0.00"
                  value={form.amount}
                  onChange={(e) => setForm((p) => ({ ...p, amount: e.target.value }))}
                  required
                />
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">Date</label>
                <input
                  type="date"
                  className="form-input"
                  value={form.expense_date}
                  onChange={(e) => setForm((p) => ({ ...p, expense_date: e.target.value }))}
                  required
                />
              </div>
            </div>

            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label">Notes (Optional)</label>
              <input
                type="text"
                className="form-input"
                placeholder="Optional note..."
                value={form.notes}
                onChange={(e) => setForm((p) => ({ ...p, notes: e.target.value }))}
              />
            </div>

            <button type="submit" className="btn btn-primary" disabled={saving || data?.migrationPending}>
              {saving ? <><Loader2 size={14} className="spin" /> Saving...</> : <><DollarSign size={14} /> Add Expense</>}
            </button>
          </form>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-lg)" }}>
          {/* Expense Ledger Table */}
          <div className="dashboard-panel">
            <div className="dashboard-panel-header">
              <h3 style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <Receipt size={16} /> Recent Expenses
              </h3>
            </div>
            <div className="dashboard-panel-body" style={{ padding: 0 }}>
              {loading ? (
                <div style={{ padding: 32, textAlign: "center", color: "var(--text-tertiary)" }}>Loading...</div>
              ) : (data?.expenses || []).length === 0 ? (
                <div style={{ padding: 32, textAlign: "center", color: "var(--text-tertiary)", fontSize: "var(--font-size-sm)" }}>
                  No expenses logged in this period yet. Add ad spend, packaging, or shipping losses to calculate true net profit.
                </div>
              ) : (
                <div className="table-scroll-wrapper">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Description</th>
                        <th>Category</th>
                        <th>Amount</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {(data?.expenses || []).map((exp) => (
                        <tr key={exp.id}>
                          <td style={{ fontSize: "var(--font-size-xs)", color: "var(--text-tertiary)" }}>{exp.expense_date}</td>
                          <td style={{ fontWeight: 500 }}>{exp.title}</td>
                          <td>
                            <span className="status-badge confirmed">{CATEGORY_LABELS[exp.category] || exp.category}</span>
                          </td>
                          <td style={{ fontWeight: 700 }}>
                            {Number(exp.amount || 0).toLocaleString()} {exp.currency || currency}
                          </td>
                          <td>
                            <button
                              type="button"
                              className="topbar-btn"
                              style={{ width: 28, height: 28, color: "var(--accent-red)" }}
                              title="Delete expense"
                              onClick={() => handleDeleteExpense(exp.id)}
                            >
                              <Trash2 size={13} />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          {/* Product Unit Margin Table */}
          <div className="dashboard-panel">
            <div className="dashboard-panel-header">
              <h3 style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <Package size={16} /> Product Profitability (COGS vs Revenue)
              </h3>
            </div>
            <div className="dashboard-panel-body" style={{ padding: 0 }}>
              {s.productBreakdown.length === 0 ? (
                <div style={{ padding: 28, textAlign: "center", color: "var(--text-tertiary)", fontSize: "var(--font-size-sm)" }}>
                  Confirmed product sales will appear here. Set each product&apos;s Cost Price (COGS) in Products to track exact margins.
                </div>
              ) : (
                <div className="table-scroll-wrapper">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Product</th>
                        <th>Units Sold</th>
                        <th>Revenue</th>
                        <th>COGS</th>
                        <th>Gross Profit</th>
                        <th>Margin</th>
                      </tr>
                    </thead>
                    <tbody>
                      {s.productBreakdown.map((p, idx) => (
                        <tr key={p.product_id || idx}>
                          <td style={{ fontWeight: 600 }}>{p.name}</td>
                          <td>{p.units_sold}</td>
                          <td>
                            {p.revenue.toLocaleString()} {currency}
                          </td>
                          <td>
                            {p.cogs.toLocaleString()} {currency}
                          </td>
                          <td style={{ fontWeight: 700, color: p.gross_profit >= 0 ? "#22c55e" : "#f87171" }}>
                            {p.gross_profit.toLocaleString()} {currency}
                          </td>
                          <td>{p.margin_pct}%</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
