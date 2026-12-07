"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import {
  Sparkles, AlertTriangle, TrendingUp, HelpCircle, ThumbsUp,
  ArrowRight, RefreshCw, ShieldAlert, CheckCircle2,
} from "lucide-react";

export default function AIQualityIntelligence() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [days, setDays] = useState(30);

  const load = async (windowDays = days) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/ai/quality-intelligence?days=${windowDays}`);
      if (res.ok) {
        const json = await res.json();
        setData(json);
      }
    } catch (err) {
      console.error("[AIQualityIntelligence] load error:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load(days);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [days]);

  const summary = data?.summary;

  return (
    <div className="dashboard-panel" style={{ marginBottom: "var(--space-xl)" }}>
      <div className="dashboard-panel-header" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <div style={{ width: 34, height: 34, borderRadius: 10, background: "rgba(99, 102, 241, 0.14)", color: "var(--accent-primary-light)", display: "flex", alignItems: "center", justifyContent: "center" }}>
            <Sparkles size={18} />
          </div>
          <div>
            <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>AI Quality Intelligence</h3>
            <p style={{ margin: 0, fontSize: 12, color: "var(--text-tertiary)" }}>
              Live diagnostics of AI accuracy, escalations, missed sales, and knowledge gaps
            </p>
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <select
            className="form-input"
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
            style={{ width: "auto", padding: "6px 10px", fontSize: 12 }}
          >
            <option value={7}>Last 7 days</option>
            <option value={30}>Last 30 days</option>
            <option value={90}>Last 90 days</option>
          </select>
          <button
            type="button"
            onClick={() => load(days)}
            disabled={loading}
            className="btn btn-secondary btn-sm"
            style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
          >
            <RefreshCw size={13} className={loading ? "spin" : ""} /> Refresh
          </button>
        </div>
      </div>

      <div className="dashboard-panel-body" style={{ padding: "var(--space-lg)" }}>
        {loading && !summary ? (
          <div style={{ padding: "24px 0", textAlign: "center", color: "var(--text-tertiary)", fontSize: 13 }}>
            Analyzing recent AI conversations...
          </div>
        ) : summary ? (
          <>
            {/* KPI Strip */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12, marginBottom: "var(--space-lg)" }}>
              <MetricTile
                icon={<ThumbsUp size={15} />}
                label="AI Satisfaction"
                value={summary.satisfactionRate !== null ? `${summary.satisfactionRate}%` : "N/A"}
                sub={`${summary.positiveFeedbackCount} up · ${summary.negativeFeedbackCount} down`}
                color="var(--accent-green)"
              />
              <MetricTile
                icon={<ShieldAlert size={15} />}
                label="Escalation Rate"
                value={`${summary.escalationRate}%`}
                sub={`${summary.escalatedCount} of ${summary.totalConversations} chats`}
                color={summary.escalationRate > 25 ? "var(--accent-orange)" : "var(--accent-primary-light)"}
              />
              <MetricTile
                icon={<TrendingUp size={15} />}
                label="Missed Sales"
                value={summary.missedSalesCount}
                sub="High-intent unconverted"
                color="var(--accent-orange)"
              />
              <MetricTile
                icon={<AlertTriangle size={15} />}
                label="Low Confidence"
                value={summary.lowConfidenceCount}
                sub={`Of ${summary.totalAiReplies} AI replies`}
                color="var(--accent-red)"
              />
            </div>

            {/* Recommendations + Repeated Questions */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 16 }}>
              <div>
                <h4 style={{ fontSize: 13, fontWeight: 700, marginBottom: 10, color: "var(--text-secondary)" }}>
                  Actionable Recommendations
                </h4>
                {data.recommendations?.length > 0 ? (
                  <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    {data.recommendations.map((rec) => (
                      <div key={rec.id} style={{ padding: 12, borderRadius: 10, background: "var(--bg-glass)", border: "1px solid var(--border-subtle)" }}>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 4 }}>
                          <strong style={{ fontSize: 13, color: "var(--text-primary)" }}>{rec.title}</strong>
                          <span className={`badge ${rec.severity === "high" ? "badge-warning" : "badge-primary"}`} style={{ fontSize: 10 }}>
                            {rec.severity}
                          </span>
                        </div>
                        <p style={{ fontSize: 12, color: "var(--text-tertiary)", margin: "0 0 8px 0" }}>{rec.description}</p>
                        <Link href={rec.actionHref} style={{ fontSize: 12, fontWeight: 600, color: "var(--accent-primary-light)", display: "inline-flex", alignItems: "center", gap: 4 }}>
                          {rec.actionLabel} <ArrowRight size={12} />
                        </Link>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div style={{ padding: 16, borderRadius: 10, background: "var(--bg-glass)", border: "1px solid var(--border-subtle)", display: "flex", alignItems: "center", gap: 8, fontSize: 13, color: "var(--accent-green)" }}>
                    <CheckCircle2 size={16} /> No critical knowledge or quality gaps detected.
                  </div>
                )}
              </div>

              <div>
                <h4 style={{ fontSize: 13, fontWeight: 700, marginBottom: 10, color: "var(--text-secondary)" }}>
                  Repeated Customer Questions (FAQ Candidates)
                </h4>
                {data.repeatedQuestions?.length > 0 ? (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    {data.repeatedQuestions.map((q, idx) => (
                      <div key={idx} style={{ padding: "10px 12px", borderRadius: 10, background: "var(--bg-glass)", border: "1px solid var(--border-subtle)", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                          <HelpCircle size={14} style={{ color: "var(--accent-primary-light)", flexShrink: 0 }} />
                          <span style={{ fontSize: 12, color: "var(--text-primary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {q.question}
                          </span>
                        </div>
                        <span className="badge badge-primary" style={{ fontSize: 10, flexShrink: 0 }}>{q.count}×</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div style={{ padding: 16, borderRadius: 10, background: "var(--bg-glass)", border: "1px solid var(--border-subtle)", fontSize: 12, color: "var(--text-tertiary)" }}>
                    No repeated unanswered questions detected in the last {days} days.
                  </div>
                )}
              </div>
            </div>
          </>
        ) : (
          <div style={{ padding: "16px 0", textAlign: "center", color: "var(--text-tertiary)", fontSize: 13 }}>
            Unable to load AI Quality Intelligence right now.
          </div>
        )}
      </div>
    </div>
  );
}

function MetricTile({ icon, label, value, sub, color }) {
  return (
    <div style={{ padding: 12, borderRadius: 12, background: "var(--bg-glass)", border: "1px solid var(--border-subtle)" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11, color: "var(--text-tertiary)", marginBottom: 6 }}>
        <span style={{ color }}>{icon}</span>
        <span>{label}</span>
      </div>
      <div style={{ fontSize: 22, fontWeight: 800, color, lineHeight: 1.1 }}>{value}</div>
      <div style={{ fontSize: 11, color: "var(--text-tertiary)", marginTop: 4 }}>{sub}</div>
    </div>
  );
}
