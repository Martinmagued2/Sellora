"use client";

import { useState, useEffect } from "react";
import { Sparkles, TrendingUp, AlertTriangle, Package, Send, Lightbulb, RefreshCw, X, Trash2 } from "lucide-react";

const INTENT_META = {
  ready_to_buy: { label: "Ready to Buy", color: "#22C55E", bg: "rgba(34, 197, 94, 0.14)" },
  high: { label: "High Intent", color: "#10B981", bg: "rgba(16, 185, 129, 0.14)" },
  medium: { label: "Considering", color: "#F59E0B", bg: "rgba(245, 158, 11, 0.14)" },
  low: { label: "Browsing", color: "#6366F1", bg: "rgba(99, 102, 241, 0.14)" },
  none: { label: "General", color: "var(--text-tertiary)", bg: "var(--bg-tertiary)" },
};

const PROVENANCE_META = {
  explicit: { label: "Stated", color: "#22C55E" },
  observed: { label: "Observed", color: "#38BDF8" },
  inferred: { label: "Inferred", color: "#F59E0B" },
};

function formatCategory(cat = "") {
  return String(cat)
    .replace(/^preference_/, "")
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * CustomerIntelligencePanel — displays real, tenant-isolated customer RAG intelligence:
 *  - Purchase Intent indicator + detected signals
 *  - Structured Customer Preferences (with Explicit / Observed / Inferred provenance)
 *  - Discussed products & Unresolved issues
 *  - Personalized Real-Catalog Product Recommendations (with 1-click Send)
 *  - Consent-safe Proactive Follow-Up drafts (with 1-click Draft Reply)
 */
export default function CustomerIntelligencePanel({
  customerId,
  onUseDraftReply,
  onSendProduct,
}) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [mutatingMemory, setMutatingMemory] = useState(false);

  const loadIntelligence = async (id) => {
    if (!id) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/customers/${encodeURIComponent(id)}/intelligence`);
      if (res.ok) {
        const json = await res.json();
        if (json.success) setData(json);
      }
    } catch {
      // Non-blocking
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteMemory = async (memoryId) => {
    if (!memoryId || mutatingMemory) return;
    setMutatingMemory(true);
    try {
      const res = await fetch(`/api/ai/operations/memories?id=${encodeURIComponent(memoryId)}`, {
        method: "DELETE",
      });
      if (res.ok) {
        await loadIntelligence(customerId);
      }
    } catch {
      // Non-blocking
    } finally {
      setMutatingMemory(false);
    }
  };

  const handlePurgeAll = async () => {
    if (!customerId || mutatingMemory) return;
    if (typeof window !== "undefined" && !window.confirm("Delete all stored AI memories and intent signals for this customer?")) {
      return;
    }
    setMutatingMemory(true);
    try {
      const res = await fetch("/api/ai/operations/memories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "purge_customer", customerId }),
      });
      if (res.ok) {
        await loadIntelligence(customerId);
      }
    } catch {
      // Non-blocking
    } finally {
      setMutatingMemory(false);
    }
  };

  useEffect(() => {
    let active = true;
    if (!customerId) return;
    (async () => {
      await Promise.resolve();
      if (active) await loadIntelligence(customerId);
    })();
    return () => {
      active = false;
    };
  }, [customerId]);

  if (!customerId) return null;

  const intent = data?.purchaseIntent || { score: 0, level: "none", signals: [], summary: "" };
  const intentStyle = INTENT_META[intent.level] || INTENT_META.none;

  return (
    <div style={{ padding: "12px var(--space-md)", borderBottom: "1px solid var(--border-subtle)" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.04em", color: "var(--accent-primary-light)" }}>
          <Sparkles size={12} />
          <span>Customer Intelligence</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          {data?.preferences?.length > 0 && (
            <button
              type="button"
              onClick={handlePurgeAll}
              disabled={mutatingMemory}
              title="Purge all AI memories for this customer (Privacy / GDPR)"
              style={{
                background: "transparent",
                border: "none",
                color: "var(--text-tertiary)",
                cursor: "pointer",
                padding: 2,
                display: "inline-flex",
              }}
            >
              <Trash2 size={12} />
            </button>
          )}
          <button
            type="button"
            onClick={() => loadIntelligence(customerId)}
            disabled={loading}
            title="Refresh customer intelligence"
            style={{
              background: "transparent",
              border: "none",
              color: "var(--text-tertiary)",
              cursor: "pointer",
              padding: 2,
              display: "inline-flex",
            }}
          >
            <RefreshCw size={12} className={loading ? "spin" : ""} />
          </button>
        </div>
      </div>

      {loading && !data ? (
        <div style={{ fontSize: 11.5, color: "var(--text-tertiary)", padding: "6px 0" }}>
          Analyzing customer profile…
        </div>
      ) : !data ? null : (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {/* 1. Purchase Intent Indicator */}
          <div
            style={{
              padding: "8px 10px",
              borderRadius: 9,
              background: "var(--bg-tertiary)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, marginBottom: 4 }}>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11, fontWeight: 600, color: "var(--text-secondary)" }}>
                <TrendingUp size={12} style={{ color: intentStyle.color }} />
                Buying Intent
              </span>
              <span
                style={{
                  fontSize: 10,
                  fontWeight: 700,
                  padding: "2px 7px",
                  borderRadius: 999,
                  background: intentStyle.bg,
                  color: intentStyle.color,
                }}
              >
                {intentStyle.label} · {intent.score}%
              </span>
            </div>
            <div style={{ height: 4, borderRadius: 4, background: "var(--border-subtle)", overflow: "hidden", marginBottom: 5 }}>
              <div
                style={{
                  width: `${Math.max(4, intent.score)}%`,
                  height: "100%",
                  background: intentStyle.color,
                  transition: "width 0.3s ease",
                }}
              />
            </div>
            <div style={{ fontSize: 11, color: "var(--text-tertiary)", lineHeight: 1.35 }}>
              {intent.summary}
            </div>
          </div>

          {/* 2. Unresolved Issues */}
          {data.unresolvedIssues?.length > 0 && (
            <div
              style={{
                padding: "8px 10px",
                borderRadius: 9,
                background: "rgba(239, 68, 68, 0.08)",
                border: "1px solid rgba(239, 68, 68, 0.25)",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 11, fontWeight: 700, color: "#f87171", marginBottom: 4 }}>
                <AlertTriangle size={12} /> Open Issues ({data.unresolvedIssues.length})
              </div>
              {data.unresolvedIssues.slice(0, 2).map((issue, idx) => (
                <div key={idx} style={{ fontSize: 11, color: "var(--text-secondary)", lineHeight: 1.35 }}>
                  • {issue.summary}
                </div>
              ))}
            </div>
          )}

          {/* 3. Known Preferences & Memories */}
          {data.preferences?.length > 0 && (
            <div>
              <div style={{ fontSize: 10.5, fontWeight: 700, color: "var(--text-tertiary)", textTransform: "uppercase", marginBottom: 5 }}>
                Known Preferences
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                {data.preferences.slice(0, 6).map((pref) => {
                  const pMeta = PROVENANCE_META[pref.provenance] || PROVENANCE_META.inferred;
                  return (
                    <span
                      key={pref.id}
                      title={`${formatCategory(pref.category)}: ${pref.memory_value} (${pMeta.label}, ${Math.round((Number(pref.confidence) || 0.8) * 100)}% confidence)`}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 4,
                        fontSize: 10.5,
                        padding: "3px 7px",
                        borderRadius: 6,
                        background: "var(--bg-tertiary)",
                        border: "1px solid var(--border-subtle)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      <span style={{ width: 6, height: 6, borderRadius: "50%", background: pMeta.color, flexShrink: 0 }} />
                      <strong style={{ color: "var(--text-primary)", fontWeight: 600 }}>
                        {formatCategory(pref.category)}:
                      </strong>{" "}
                      {pref.memory_value}
                      <button
                        type="button"
                        onClick={() => handleDeleteMemory(pref.id)}
                        disabled={mutatingMemory}
                        title="Remove this memory"
                        aria-label={`Remove ${pref.memory_value}`}
                        style={{
                          background: "transparent",
                          border: "none",
                          color: "var(--text-tertiary)",
                          cursor: "pointer",
                          padding: 0,
                          marginLeft: 2,
                          display: "inline-flex",
                        }}
                      >
                        <X size={10} />
                      </button>
                    </span>
                  );
                })}
              </div>
            </div>
          )}

          {/* 4. Discussed Products */}
          {data.discussedProducts?.length > 0 && (
            <div>
              <div style={{ fontSize: 10.5, fontWeight: 700, color: "var(--text-tertiary)", textTransform: "uppercase", marginBottom: 4 }}>
                Discussed Products
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                {data.discussedProducts.slice(0, 4).map((dp, i) => (
                  <span
                    key={i}
                    style={{
                      fontSize: 10.5,
                      padding: "2px 7px",
                      borderRadius: 6,
                      background: "rgba(99, 102, 241, 0.12)",
                      color: "var(--accent-primary-light)",
                      fontWeight: 600,
                    }}
                  >
                    {dp.name}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* 5. Personalized Product Recommendations */}
          {data.recommendations?.length > 0 && (
            <div>
              <div style={{ fontSize: 10.5, fontWeight: 700, color: "var(--text-tertiary)", textTransform: "uppercase", marginBottom: 5 }}>
                Recommended for Customer
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {data.recommendations.slice(0, 3).map((rec) => (
                  <div
                    key={rec.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      padding: "6px 8px",
                      borderRadius: 8,
                      background: "var(--bg-tertiary)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: 11.5, fontWeight: 600, color: "var(--text-primary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        <Package size={11} style={{ display: "inline", marginRight: 4, verticalAlign: "-1px" }} />
                        {rec.name}
                      </div>
                      <div style={{ fontSize: 10, color: "var(--text-tertiary)" }}>
                        {rec.price.toLocaleString()} {data.currency} · {rec.stock} in stock
                        {rec.matchReasons?.[0] ? ` · ${rec.matchReasons[0]}` : ""}
                      </div>
                    </div>
                    {onSendProduct && (
                      <button
                        type="button"
                        onClick={() => onSendProduct(rec)}
                        className="btn btn-secondary btn-sm"
                        style={{ padding: "3px 7px", fontSize: 10.5, height: 24, flexShrink: 0 }}
                        title="Send product card in chat"
                      >
                        <Send size={10} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 6. Proactive Follow-Up Suggestion */}
          {data.followUpSuggestions?.length > 0 && (
            <div
              style={{
                padding: "8px 10px",
                borderRadius: 9,
                background: "rgba(99, 102, 241, 0.08)",
                border: "1px solid rgba(99, 102, 241, 0.24)",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 11, fontWeight: 700, color: "var(--accent-primary-light)", marginBottom: 4 }}>
                <Lightbulb size={12} /> {data.followUpSuggestions[0].title}
              </div>
              <div style={{ fontSize: 11, color: "var(--text-secondary)", lineHeight: 1.35, marginBottom: 6 }}>
                {data.followUpSuggestions[0].reason}
              </div>
              {onUseDraftReply && (
                <button
                  type="button"
                  onClick={() => onUseDraftReply(data.followUpSuggestions[0].suggestedMessage)}
                  className="btn btn-secondary btn-sm"
                  style={{ width: "100%", height: 26, fontSize: 11, justifyContent: "center" }}
                >
                  Use Suggested Follow-Up
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
