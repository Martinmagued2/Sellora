"use client";

import { useState, useEffect, useCallback } from "react";
import {
  Activity,
  BarChart3,
  Brain,
  Zap,
  AlertTriangle,
  CheckCircle2,
  Clock,
  RefreshCw,
  Trash2,
  Eye,
  Pause,
  Play,
  ShieldAlert,
} from "lucide-react";

const TABS = [
  { id: "analytics", label: "Agent Analytics", icon: BarChart3 },
  { id: "workflows", label: "Proactive Workflows", icon: Zap },
  { id: "observability", label: "Observability & Traces", icon: Activity },
  { id: "memories", label: "Customer Intelligence", icon: Brain },
];

export default function AiOperationsPage() {
  const [activeTab, setActiveTab] = useState("analytics");
  const [days, setDays] = useState(30);
  const [agentFilter, setAgentFilter] = useState("all");
  const [channelFilter, setChannelFilter] = useState("all");

  const [analytics, setAnalytics] = useState(null);
  const [workflowsData, setWorkflowsData] = useState({ workflows: [], runs: [] });
  const [obsData, setObsData] = useState({ traces: [], toolLogs: [] });
  const [memories, setMemories] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const [previewText, setPreviewText] = useState(null);
  const [selectedTrace, setSelectedTrace] = useState(null);
  const [savingWorkflow, setSavingWorkflow] = useState(null);

  const loadTabData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (activeTab === "analytics") {
        const res = await fetch(
          `/api/ai/operations/analytics?days=${days}&agent=${agentFilter}&channel=${channelFilter}`
        );
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Failed to load analytics");
        setAnalytics(data);
      } else if (activeTab === "workflows") {
        const res = await fetch("/api/ai/operations/workflows");
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Failed to load workflows");
        setWorkflowsData({ workflows: data.workflows || [], runs: data.runs || [] });
      } else if (activeTab === "observability") {
        const res = await fetch(
          `/api/ai/operations/observability?limit=40&agent=${agentFilter}`
        );
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Failed to load traces");
        setObsData({ traces: data.traces || [], toolLogs: data.toolLogs || [] });
      } else if (activeTab === "memories") {
        const res = await fetch("/api/ai/operations/memories");
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Failed to load customer memories");
        setMemories(data.memories || []);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [activeTab, days, agentFilter, channelFilter]);

  useEffect(() => {
    let active = true;
    const run = async () => {
      await Promise.resolve();
      if (active) await loadTabData();
    };
    run();
    return () => {
      active = false;
    };
  }, [loadTabData]);

  const updateWorkflow = async (wf, patch) => {
    setSavingWorkflow(wf.workflow_type);
    try {
      const res = await fetch("/api/ai/operations/workflows", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...wf, ...patch }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to save workflow");
      await loadTabData();
    } catch (err) {
      setError(err.message);
    } finally {
      setSavingWorkflow(null);
    }
  };

  const previewWorkflowMessage = async (wf, language = "en") => {
    try {
      const res = await fetch("/api/ai/operations/workflows", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workflow_type: wf.workflow_type,
          language,
          message_template: wf.message_template,
        }),
      });
      const data = await res.json();
      if (data.preview) setPreviewText({ title: wf.name, text: data.preview });
    } catch (err) {
      setError(err.message);
    }
  };

  const handleDeleteMemory = async (id) => {
    try {
      const res = await fetch(`/api/ai/operations/memories?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (res.ok) {
        setMemories((prev) => prev.filter((m) => m.id !== id));
      }
    } catch (err) {
      setError(err.message);
    }
  };

  const cardStyle = {
    background: "var(--bg-card)",
    border: "1px solid var(--border-subtle)",
    borderRadius: "12px",
    padding: "20px",
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "24px", maxWidth: "1280px" }}>
      {/* Header */}
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "16px" }}>
        <div>
          <h1 style={{ fontSize: "24px", fontWeight: 700, margin: 0, letterSpacing: "-0.02em" }}>
            AI Intelligence &amp; Operations
          </h1>
          <p style={{ color: "var(--text-tertiary)", fontSize: "14px", marginTop: "4px" }}>
            Real-time agent performance, proactive workflows, execution traces, and persistent customer memory.
          </p>
        </div>
        <button
          onClick={loadTabData}
          className="btn btn-secondary btn-sm"
          style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
        >
          <RefreshCw size={14} /> Refresh
        </button>
      </div>

      {/* Tabs */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", borderBottom: "1px solid var(--border-subtle)", paddingBottom: "12px" }}>
        {TABS.map((t) => {
          const Icon = t.icon;
          const active = activeTab === t.id;
          return (
            <button
              key={t.id}
              onClick={() => setActiveTab(t.id)}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "8px",
                padding: "9px 14px",
                borderRadius: "9px",
                fontSize: "13px",
                fontWeight: 600,
                cursor: "pointer",
                border: active ? "1px solid var(--accent-primary)" : "1px solid var(--border-subtle)",
                background: active ? "rgba(99, 102, 241, 0.14)" : "var(--bg-card)",
                color: active ? "var(--text-primary)" : "var(--text-secondary)",
              }}
            >
              <Icon size={15} />
              {t.label}
            </button>
          );
        })}
      </div>

      {error && (
        <div
          style={{
            padding: "12px 16px",
            borderRadius: "10px",
            background: "rgba(239, 68, 68, 0.1)",
            border: "1px solid rgba(239, 68, 68, 0.3)",
            color: "#FCA5A5",
            fontSize: "13px",
          }}
        >
          {error}
        </div>
      )}

      {/* ─── TAB 1: AGENT PERFORMANCE ANALYTICS ─── */}
      {activeTab === "analytics" && (
        <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "10px" }}>
            <select
              className="form-input"
              style={{ width: "auto", fontSize: "13px" }}
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
            >
              <option value={7}>Last 7 days</option>
              <option value={30}>Last 30 days</option>
              <option value={90}>Last 90 days</option>
            </select>
            <select
              className="form-input"
              style={{ width: "auto", fontSize: "13px" }}
              value={agentFilter}
              onChange={(e) => setAgentFilter(e.target.value)}
            >
              <option value="all">All Agents</option>
              <option value="sales">Sales Agent</option>
              <option value="support">Support Agent</option>
              <option value="order_tracking">Order Tracker</option>
            </select>
            <select
              className="form-input"
              style={{ width: "auto", fontSize: "13px" }}
              value={channelFilter}
              onChange={(e) => setChannelFilter(e.target.value)}
            >
              <option value="all">All Channels</option>
              <option value="whatsapp">WhatsApp</option>
              <option value="instagram">Instagram</option>
              <option value="facebook">Messenger</option>
              <option value="telegram">Telegram</option>
            </select>
          </div>

          {loading ? (
            <div style={{ ...cardStyle, color: "var(--text-tertiary)", fontSize: "14px" }}>
              Loading verified agent analytics…
            </div>
          ) : analytics ? (
            <>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: "14px" }}>
                {[
                  { label: "AI Conversations", value: analytics.overview.totalConversations },
                  { label: "Messages Processed", value: analytics.overview.messagesProcessed },
                  { label: "Orders Created", value: analytics.overview.ordersCreated },
                  { label: "Conversion Rate", value: `${analytics.overview.conversionRatePct}%` },
                  { label: "Attributed Revenue", value: `${analytics.overview.attributedRevenue} EGP` },
                  { label: "Avg Response Latency", value: `${analytics.overview.avgLatencyMs} ms` },
                  { label: "Escalations", value: analytics.overview.escalationVolume },
                  { label: "Est. LLM Cost", value: `$${analytics.overview.estimatedCostUsd}` },
                ].map((kpi) => (
                  <div key={kpi.label} style={cardStyle}>
                    <div style={{ fontSize: "12px", color: "var(--text-tertiary)", marginBottom: "6px" }}>
                      {kpi.label}
                    </div>
                    <div style={{ fontSize: "22px", fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>
                      {kpi.value}
                    </div>
                  </div>
                ))}
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: "16px" }}>
                <div style={cardStyle}>
                  <h3 style={{ fontSize: "15px", fontWeight: 700, marginBottom: "12px" }}>Sales Agent</h3>
                  <div style={{ display: "flex", flexDirection: "column", gap: "8px", fontSize: "13px", color: "var(--text-secondary)" }}>
                    <div>Conversations: <strong>{analytics.agents.sales.conversations}</strong></div>
                    <div>Recommendations Run: <strong>{analytics.agents.sales.productsRecommendedCalls}</strong></div>
                    <div>Orders Created: <strong>{analytics.agents.sales.ordersCreated}</strong></div>
                    <div>Avg Order Value: <strong>{analytics.agents.sales.averageOrderValue} EGP</strong></div>
                    <div>Coupon Orders: <strong>{analytics.agents.sales.couponOrders}</strong></div>
                  </div>
                </div>

                <div style={cardStyle}>
                  <h3 style={{ fontSize: "15px", fontWeight: 700, marginBottom: "12px" }}>Support Agent</h3>
                  <div style={{ display: "flex", flexDirection: "column", gap: "8px", fontSize: "13px", color: "var(--text-secondary)" }}>
                    <div>Conversations: <strong>{analytics.agents.support.conversations}</strong></div>
                    <div>Resolved: <strong>{analytics.agents.support.resolved}</strong></div>
                    <div>Escalated: <strong>{analytics.agents.support.escalated}</strong> ({analytics.agents.support.escalationRatePct}%)</div>
                    <div>Open / Unresolved: <strong>{analytics.agents.support.unresolved}</strong></div>
                  </div>
                </div>

                <div style={cardStyle}>
                  <h3 style={{ fontSize: "15px", fontWeight: 700, marginBottom: "12px" }}>Order Tracker &amp; System</h3>
                  <div style={{ display: "flex", flexDirection: "column", gap: "8px", fontSize: "13px", color: "var(--text-secondary)" }}>
                    <div>Tracking Requests: <strong>{analytics.agents.order_tracking.requests}</strong></div>
                    <div>Successful Lookups: <strong>{analytics.agents.order_tracking.successfulLookups}</strong></div>
                    <div>Failed Lookups: <strong>{analytics.agents.order_tracking.failedLookups}</strong></div>
                    <div>Tool Success Rate: <strong>{analytics.system.toolSuccessRatePct}%</strong> ({analytics.system.toolCalls} calls)</div>
                    <div>Agent Handoffs: <strong>{analytics.system.handoffFrequency}</strong></div>
                  </div>
                </div>

                {analytics.rag && (
                  <div style={cardStyle}>
                    <h3 style={{ fontSize: "15px", fontWeight: 700, marginBottom: "12px" }}>RAG &amp; Personalization Quality</h3>
                    <div style={{ display: "flex", flexDirection: "column", gap: "8px", fontSize: "13px", color: "var(--text-secondary)" }}>
                      <div>Avg Retrieval Latency: <strong>{analytics.rag.avgRetrievalLatencyMs} ms</strong></div>
                      <div>Avg Memories / Reply: <strong>{analytics.rag.avgMemoriesPerReply}</strong></div>
                      <div>Vector Search Hit Rate: <strong>{analytics.rag.vectorSearchHitRatePct}%</strong></div>
                      <div>Personalization Rate: <strong>{analytics.rag.personalizationRatePct}%</strong></div>
                      <div>Guardrail Blocks: <strong>{analytics.rag.hallucinationGuardCount}</strong></div>
                    </div>
                  </div>
                )}
              </div>
            </>
          ) : null}
        </div>
      )}

      {/* ─── TAB 2: PROACTIVE AGENT WORKFLOWS ─── */}
      {activeTab === "workflows" && (
        <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
          {previewText && (
            <div style={{ ...cardStyle, borderColor: "var(--accent-primary)" }}>
              <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "8px" }}>
                <strong style={{ fontSize: "14px" }}>Message Preview — {previewText.title}</strong>
                <button className="btn btn-secondary btn-sm" onClick={() => setPreviewText(null)}>
                  Close
                </button>
              </div>
              <p style={{ fontSize: "14px", color: "var(--text-secondary)", margin: 0 }}>{previewText.text}</p>
            </div>
          )}

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(310px, 1fr))", gap: "16px" }}>
            {workflowsData.workflows.map((wf) => (
              <div key={wf.workflow_type} style={cardStyle}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "10px" }}>
                  <h3 style={{ fontSize: "15px", fontWeight: 700, margin: 0 }}>{wf.name}</h3>
                  <span
                    style={{
                      fontSize: "11px",
                      fontWeight: 600,
                      padding: "3px 8px",
                      borderRadius: "6px",
                      background: wf.is_enabled && !wf.is_paused ? "rgba(16,185,129,0.14)" : "rgba(148,163,184,0.14)",
                      color: wf.is_enabled && !wf.is_paused ? "#10B981" : "var(--text-tertiary)",
                    }}
                  >
                    {wf.is_paused ? "Paused" : wf.is_enabled ? "Active" : "Disabled"}
                  </span>
                </div>

                <div style={{ fontSize: "12px", color: "var(--text-tertiary)", display: "flex", flexDirection: "column", gap: "6px", marginBottom: "14px" }}>
                  <div>Inactivity delay: <strong>{wf.inactivity_minutes} min</strong> · Cooldown: <strong>{wf.cooldown_hours}h</strong></div>
                  <div>Quiet hours: <strong>{wf.quiet_hours_start}:00 – {wf.quiet_hours_end}:00</strong> ({wf.timezone})</div>
                  <div>Marketing consent required: <strong>{wf.require_marketing_consent ? "Yes (strict)" : "Contextual 24h window"}</strong></div>
                </div>

                <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
                  <button
                    className="btn btn-primary btn-sm"
                    disabled={savingWorkflow === wf.workflow_type}
                    onClick={() => updateWorkflow(wf, { is_enabled: !wf.is_enabled, is_paused: false })}
                  >
                    {wf.is_enabled ? "Disable" : "Enable"}
                  </button>
                  {wf.is_enabled && (
                    <button
                      className="btn btn-secondary btn-sm"
                      disabled={savingWorkflow === wf.workflow_type}
                      onClick={() => updateWorkflow(wf, { is_paused: !wf.is_paused })}
                    >
                      {wf.is_paused ? <><Play size={12} /> Resume</> : <><Pause size={12} /> Pause</>}
                    </button>
                  )}
                  <button
                    className="btn btn-secondary btn-sm"
                    onClick={() => previewWorkflowMessage(wf, "en")}
                  >
                    <Eye size={12} /> Preview EN
                  </button>
                  <button
                    className="btn btn-secondary btn-sm"
                    onClick={() => previewWorkflowMessage(wf, "ar")}
                  >
                    <Eye size={12} /> Preview AR
                  </button>
                </div>
              </div>
            ))}
          </div>

          <div style={cardStyle}>
            <h3 style={{ fontSize: "15px", fontWeight: 700, marginBottom: "12px" }}>Recent Proactive Runs</h3>
            {workflowsData.runs.length === 0 ? (
              <p style={{ fontSize: "13px", color: "var(--text-tertiary)", margin: 0 }}>
                No proactive workflow runs recorded yet. Enable a workflow above to start evaluating eligible conversations.
              </p>
            ) : (
              <div style={{ overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "13px" }}>
                  <thead>
                    <tr style={{ textAlign: "left", borderBottom: "1px solid var(--border-subtle)", color: "var(--text-tertiary)" }}>
                      <th style={{ padding: "8px" }}>Workflow</th>
                      <th style={{ padding: "8px" }}>Channel</th>
                      <th style={{ padding: "8px" }}>Status</th>
                      <th style={{ padding: "8px" }}>Detail</th>
                      <th style={{ padding: "8px" }}>Time</th>
                    </tr>
                  </thead>
                  <tbody>
                    {workflowsData.runs.map((r) => (
                      <tr key={r.id} style={{ borderBottom: "1px solid var(--border-subtle)" }}>
                        <td style={{ padding: "8px" }}>{r.workflow_type}</td>
                        <td style={{ padding: "8px" }}>{r.channel || "—"}</td>
                        <td style={{ padding: "8px" }}>{r.status}</td>
                        <td style={{ padding: "8px", color: "var(--text-tertiary)" }}>{r.skip_reason || r.error_message || "Delivered"}</td>
                        <td style={{ padding: "8px", color: "var(--text-tertiary)" }}>{new Date(r.created_at).toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ─── TAB 3: OBSERVABILITY & TRACES ─── */}
      {activeTab === "observability" && (
        <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
          {selectedTrace && (
            <div style={{ ...cardStyle, borderColor: "var(--accent-primary)" }}>
              <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "10px" }}>
                <strong>Conversation Execution Timeline ({selectedTrace.agent_name})</strong>
                <button className="btn btn-secondary btn-sm" onClick={() => setSelectedTrace(null)}>Close</button>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: "6px", fontSize: "13px" }}>
                {(selectedTrace.timeline || []).map((step, idx) => (
                  <div key={idx} style={{ display: "flex", gap: "10px", alignItems: "center" }}>
                    <CheckCircle2 size={14} style={{ color: "#10B981", flexShrink: 0 }} />
                    <span><strong>{step.step}</strong></span>
                    <span style={{ color: "var(--text-tertiary)" }}>
                      {JSON.stringify({ ...step, step: undefined })}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div style={cardStyle}>
            <h3 style={{ fontSize: "15px", fontWeight: 700, marginBottom: "12px" }}>Recent Agent Execution Traces</h3>
            {obsData.traces.length === 0 ? (
              <p style={{ fontSize: "13px", color: "var(--text-tertiary)", margin: 0 }}>
                No execution traces recorded yet. Incoming customer messages will populate traces automatically.
              </p>
            ) : (
              <div style={{ overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "13px" }}>
                  <thead>
                    <tr style={{ textAlign: "left", borderBottom: "1px solid var(--border-subtle)", color: "var(--text-tertiary)" }}>
                      <th style={{ padding: "8px" }}>Agent</th>
                      <th style={{ padding: "8px" }}>Intent / Source</th>
                      <th style={{ padding: "8px" }}>Tools</th>
                      <th style={{ padding: "8px" }}>Latency</th>
                      <th style={{ padding: "8px" }}>Status</th>
                      <th style={{ padding: "8px" }}>Timeline</th>
                    </tr>
                  </thead>
                  <tbody>
                    {obsData.traces.map((tr) => (
                      <tr key={tr.id} style={{ borderBottom: "1px solid var(--border-subtle)" }}>
                        <td style={{ padding: "8px", fontWeight: 600 }}>{tr.agent_name}</td>
                        <td style={{ padding: "8px" }}>{tr.router_intent || "—"} <span style={{ color: "var(--text-tertiary)" }}>({tr.routing_source})</span></td>
                        <td style={{ padding: "8px" }}>{tr.tool_calls_count} ({tr.tool_failures_count} err)</td>
                        <td style={{ padding: "8px" }}><Clock size={12} style={{ marginRight: 4 }} />{tr.latency_ms}ms</td>
                        <td style={{ padding: "8px" }}>
                          {tr.error_category ? (
                            <span style={{ color: "#F87171", display: "inline-flex", alignItems: "center", gap: 4 }}>
                              <AlertTriangle size={12} /> {tr.error_category}
                            </span>
                          ) : tr.escalated ? (
                            <span style={{ color: "#F59E0B", display: "inline-flex", alignItems: "center", gap: 4 }}>
                              <ShieldAlert size={12} /> Escalated
                            </span>
                          ) : (
                            <span style={{ color: "#10B981" }}>{tr.resolution_status || "ok"}</span>
                          )}
                        </td>
                        <td style={{ padding: "8px" }}>
                          <button className="btn btn-secondary btn-sm" onClick={() => setSelectedTrace(tr)}>
                            Inspect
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
      )}

      {/* ─── TAB 4: PERSISTENT CUSTOMER INTELLIGENCE ─── */}
      {activeTab === "memories" && (
        <div style={cardStyle}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "14px" }}>
            <h3 style={{ fontSize: "15px", fontWeight: 700, margin: 0 }}>Structured Customer Memories</h3>
            <button
              className="btn btn-secondary btn-sm"
              onClick={async () => {
                await fetch("/api/ai/operations/memories", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ action: "purge_expired" }),
                });
                loadTabData();
              }}
            >
              Purge Expired
            </button>
          </div>
          {memories.length === 0 ? (
            <p style={{ fontSize: "13px", color: "var(--text-tertiary)", margin: 0 }}>
              No active customer memories stored yet. Preferences stated by customers (colors, sizes, budget, language) are captured automatically during conversations.
            </p>
          ) : (
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "13px" }}>
                <thead>
                  <tr style={{ textAlign: "left", borderBottom: "1px solid var(--border-subtle)", color: "var(--text-tertiary)" }}>
                    <th style={{ padding: "8px" }}>Customer</th>
                    <th style={{ padding: "8px" }}>Category</th>
                    <th style={{ padding: "8px" }}>Value</th>
                    <th style={{ padding: "8px" }}>Provenance</th>
                    <th style={{ padding: "8px" }}>Confidence</th>
                    <th style={{ padding: "8px" }}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {memories.map((m) => (
                    <tr key={m.id} style={{ borderBottom: "1px solid var(--border-subtle)" }}>
                      <td style={{ padding: "8px" }}>{m.customer?.name || m.customer_id?.slice(0, 8)}</td>
                      <td style={{ padding: "8px" }}>{m.category}</td>
                      <td style={{ padding: "8px", fontWeight: 600 }}>{m.memory_value}</td>
                      <td style={{ padding: "8px" }}>{m.provenance}</td>
                      <td style={{ padding: "8px" }}>{Math.round((Number(m.confidence) || 0) * 100)}%</td>
                      <td style={{ padding: "8px" }}>
                        <button
                          className="btn btn-secondary btn-sm"
                          style={{ color: "var(--accent-red)" }}
                          onClick={() => handleDeleteMemory(m.id)}
                          aria-label="Delete memory"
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
      )}
    </div>
  );
}
