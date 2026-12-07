"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Plus, Play, Pause, Trash2, GitBranch, ArrowUpRight, Loader2 } from "lucide-react";
import { useToast } from "../components/ToastProvider";
import { useConfirm } from "../components/ConfirmProvider";

const TRIGGER_LABELS = {
  message_received: "Inbound message",
  keyword_match: "Keyword match",
  order_created: "Order created",
  cart_abandoned: "Abandoned cart",
  keyword: "Keyword trigger",
  intent: "Intent trigger",
  channel: "Channel trigger",
  schedule: "Schedule trigger",
  manual: "Manual trigger",
};

export default function FlowBuilderPage() {
  const router = useRouter();
  const toast = useToast();
  const confirmAction = useConfirm();
  const [flows, setFlows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [newFlow, setNewFlow] = useState({
    name: "",
    description: "",
    trigger_type: "keyword_match",
  });

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/flows");
      const d = await res.json();
      setFlows(d.flows || []);
    } catch (err) {
      console.error("Failed to load flows:", err);
      toast.error("Could not load automation flows");
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/flows")
      .then((r) => r.json())
      .then((d) => {
        if (!cancelled) setFlows(d.flows || []);
      })
      .catch((err) => {
        console.error("Failed to load flows:", err);
        if (!cancelled) toast.error("Could not load automation flows");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [toast]);

  const create = async (e) => {
    e?.preventDefault?.();
    if (!newFlow.name.trim()) {
      toast.error("Please enter a flow name");
      return;
    }
    setCreating(true);
    try {
      const res = await fetch("/api/flows", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: newFlow.name.trim(),
          description: newFlow.description.trim(),
          trigger_type: newFlow.trigger_type,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to create flow");
      setShowCreate(false);
      setNewFlow({ name: "", description: "", trigger_type: "keyword_match" });
      toast.success("Flow created — opening visual builder");
      if (data.flow?.id) {
        router.push(`/dashboard/flows/${data.flow.id}`);
      } else {
        load();
      }
    } catch (err) {
      toast.error(err.message || "Failed to create flow");
    } finally {
      setCreating(false);
    }
  };

  const toggle = async (id, currentStatus) => {
    const nextStatus = currentStatus === "active" ? "paused" : "active";
    try {
      const res = await fetch(`/api/flows/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      });
      if (!res.ok) throw new Error("Failed to update status");
      setFlows((prev) => prev.map((f) => (f.id === id ? { ...f, status: nextStatus } : f)));
      toast.success(nextStatus === "active" ? "Flow activated" : "Flow paused");
    } catch (err) {
      toast.error(err.message);
    }
  };

  const del = async (id, name) => {
    const ok = await confirmAction({
      title: "Delete flow?",
      message: `Remove "${name}" permanently? Active triggers for this flow will stop immediately.`,
      confirmText: "Delete flow",
      danger: true,
    });
    if (!ok) return;
    try {
      const res = await fetch(`/api/flows/${id}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Failed to delete flow");
      setFlows((prev) => prev.filter((f) => f.id !== id));
      toast.info("Flow deleted");
    } catch (err) {
      toast.error(err.message);
    }
  };

  return (
    <div style={{ maxWidth: 1120 }}>
      <div className="page-header">
        <div>
          <h1>Flow Builder</h1>
          <p style={{ color: "var(--text-tertiary)", fontSize: 13, marginTop: 4 }}>
            Build event-driven workflows with visual triggers, conditions, actions, and dry-run testing.
          </p>
        </div>
        <div className="page-header-actions">
          <button type="button" onClick={() => setShowCreate((v) => !v)} className="btn btn-primary">
            <Plus size={16} /> New Flow
          </button>
        </div>
      </div>

      {showCreate && (
        <form
          onSubmit={create}
          className="dashboard-panel"
          style={{ padding: "20px 24px", marginBottom: 20 }}
        >
          <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 14, color: "var(--text-primary)" }}>
            Create automation flow
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 12 }}>
            <div>
              <label className="form-label">Flow name</label>
              <input
                type="text"
                className="form-input"
                placeholder="e.g. Price inquiry follow-up"
                value={newFlow.name}
                onChange={(e) => setNewFlow({ ...newFlow, name: e.target.value })}
                required
              />
            </div>
            <div>
              <label className="form-label">Trigger event</label>
              <select
                className="form-input"
                value={newFlow.trigger_type}
                onChange={(e) => setNewFlow({ ...newFlow, trigger_type: e.target.value })}
              >
                <option value="keyword_match">Keyword match in customer message</option>
                <option value="message_received">Any inbound message received</option>
                <option value="order_created">New order created</option>
                <option value="cart_abandoned">Cart abandoned</option>
              </select>
            </div>
          </div>
          <div style={{ marginBottom: 16 }}>
            <label className="form-label">Description (optional)</label>
            <input
              type="text"
              className="form-input"
              placeholder="What this workflow handles"
              value={newFlow.description}
              onChange={(e) => setNewFlow({ ...newFlow, description: e.target.value })}
            />
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="submit" disabled={creating} className="btn btn-primary btn-sm">
              {creating ? <><Loader2 size={14} className="spin" /> Creating...</> : "Create & Open Editor"}
            </button>
            <button type="button" onClick={() => setShowCreate(false)} className="btn btn-ghost btn-sm">
              Cancel
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <div style={{ textAlign: "center", padding: 64, color: "var(--text-tertiary)" }}>
          <Loader2 size={24} className="spin" />
        </div>
      ) : flows.length === 0 ? (
        <div className="dashboard-panel" style={{ textAlign: "center", padding: "56px 24px" }}>
          <GitBranch size={32} style={{ margin: "0 auto 14px", color: "var(--text-tertiary)", opacity: 0.6 }} />
          <div style={{ fontSize: 15, fontWeight: 600, color: "var(--text-primary)", marginBottom: 6 }}>
            No automation flows yet
          </div>
          <p style={{ fontSize: 13, color: "var(--text-tertiary)", maxWidth: 420, margin: "0 auto 18px" }}>
            Create a flow to route messages, send automated replies, tag customers, or notify your team on new orders.
          </p>
          <button type="button" onClick={() => setShowCreate(true)} className="btn btn-primary btn-sm">
            <Plus size={14} /> Create first flow
          </button>
        </div>
      ) : (
        <div className="dashboard-panel" style={{ overflow: "hidden" }}>
          {flows.map((f, idx) => (
            <div
              key={f.id}
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 16,
                padding: "16px 20px",
                borderTop: idx === 0 ? "none" : "1px solid var(--border-subtle)",
                flexWrap: "wrap",
              }}
            >
              <div style={{ minWidth: 220, flex: 1 }}>
                <Link
                  href={`/dashboard/flows/${f.id}`}
                  style={{
                    fontWeight: 600,
                    fontSize: 14,
                    color: "var(--text-primary)",
                    textDecoration: "none",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                  }}
                >
                  {f.name}
                  <ArrowUpRight size={14} style={{ color: "var(--text-tertiary)" }} />
                </Link>
                <div style={{ fontSize: 12.5, color: "var(--text-tertiary)", marginTop: 3 }}>
                  {f.description || "No description"} · {TRIGGER_LABELS[f.trigger_type] || f.trigger_type} · {f.total_runs || 0} runs
                </div>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span
                  style={{
                    padding: "3px 10px",
                    borderRadius: 6,
                    fontSize: 11.5,
                    fontWeight: 600,
                    textTransform: "capitalize",
                    background: f.status === "active" ? "rgba(16,185,129,0.12)" : "var(--bg-glass)",
                    color: f.status === "active" ? "var(--accent-green)" : "var(--text-tertiary)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  {f.status || "draft"}
                </span>
                <Link href={`/dashboard/flows/${f.id}`} className="btn btn-secondary btn-sm">
                  Open Builder
                </Link>
                <button
                  type="button"
                  onClick={() => toggle(f.id, f.status)}
                  className="topbar-btn"
                  title={f.status === "active" ? "Pause flow" : "Activate flow"}
                >
                  {f.status === "active" ? <Pause size={14} /> : <Play size={14} />}
                </button>
                <button
                  type="button"
                  onClick={() => del(f.id, f.name)}
                  className="topbar-btn"
                  title="Delete flow"
                >
                  <Trash2 size={14} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
