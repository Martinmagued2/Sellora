"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import {
  MessageSquare, Send, Search, Eye, EyeOff, Trash2, ShieldAlert,
  Bot, RefreshCw, CheckCircle, AlertTriangle, Settings, X, Plus,
  Loader2, Lock, Mail, Globe, Camera, Info,
} from "lucide-react";

const REASON_CODES = [
  { value: "meta_inbox_verified", label: "Verified in Meta Inbox" },
  { value: "customer_confirmed_receipt", label: "Customer confirmed receipt" },
  { value: "meta_error_confirmed_non_delivery", label: "Meta confirmed non-delivery" },
  { value: "unable_to_verify", label: "Unable to verify" },
  { value: "other", label: "Other" },
];

function formatTime(iso) {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

export default function CommentsPanel({ onBackToDMs = null }) {
  const [comments, setComments] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [channelFilter, setChannelFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [canModerate, setCanModerate] = useState(false);
  const [canReconcile, setCanReconcile] = useState(false);
  const [commentsOAuthEnabled, setCommentsOAuthEnabled] = useState(false);
  const [diagnostics, setDiagnostics] = useState(null);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [migrationPending, setMigrationPending] = useState(false);

  // Composer & action state
  const [replyText, setReplyText] = useState("");
  const [privateReplyText, setPrivateReplyText] = useState("");
  const [showPrivateReplyBox, setShowPrivateReplyBox] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState(null); // { type, message, requiresReconnect? }

  // Delete confirmation modal
  const [deleteTarget, setDeleteTarget] = useState(null);

  // Reconciliation modal (owner/admin only)
  const [reconcileTarget, setReconcileTarget] = useState(null);
  const [reconcileForm, setReconcileForm] = useState({
    action: "remain_unresolved",
    reasonCode: "unable_to_verify",
    reason: "",
    evidence: "",
    recoveredMessageId: "",
    confirmed: false,
  });

  // Automation rules modal (owner/admin only)
  const [showRulesModal, setShowRulesModal] = useState(false);
  const [rules, setRules] = useState([]);
  const [ruleForm, setRuleForm] = useState({
    channel: "all",
    enabled: false,
    mode: "approval",
    keywords: "",
    public_reply_enabled: true,
    public_reply_template: "",
    private_reply_enabled: false,
    private_reply_template: "",
    use_ai_reply: true,
  });

  const loadComments = useCallback(
    async (withDiag = false) => {
      setLoading(true);
      try {
        const params = new URLSearchParams({
          channel: channelFilter,
          filter: statusFilter,
          limit: "60",
        });
        if (search.trim()) params.set("search", search.trim());
        if (withDiag) params.set("includeDiagnostics", "1");

        const res = await fetch(`/api/comments?${params.toString()}`);
        const data = await res.json();
        if (res.ok) {
          const list = data.comments || [];
          setComments(list);
          setCanModerate(Boolean(data.canModerate));
          setCanReconcile(Boolean(data.canReconcile));
          setCommentsOAuthEnabled(Boolean(data.commentsOAuthEnabled));
          setMigrationPending(Boolean(data.migrationPending));
          if (withDiag && data.diagnostics) setDiagnostics(data.diagnostics);
          setSelectedId((prev) => {
            if (prev && list.some((c) => c.id === prev)) return prev;
            return list[0]?.id || null;
          });
        }
      } catch (err) {
        console.error("[CommentsPanel] Load error:", err);
      }
      setLoading(false);
    },
    [channelFilter, statusFilter, search]
  );

  // Initial load with diagnostics once; subsequent filter/search changes skip slow Meta Graph diagnostics
  const initialDiagLoadedRef = useRef(false);
  useEffect(() => {
    const shouldLoadDiag = !initialDiagLoadedRef.current;
    initialDiagLoadedRef.current = true;
    const timer = setTimeout(() => {
      loadComments(shouldLoadDiag);
    }, search ? 220 : 0);
    return () => clearTimeout(timer);
  }, [loadComments, search]);

  const loadRules = async () => {
    try {
      const res = await fetch("/api/comments/rules");
      const data = await res.json();
      if (res.ok) setRules(data.rules || []);
    } catch {}
  };

  const selected = comments.find((c) => c.id === selectedId) || null;

  const notifyUser = (type, message, requiresReconnect = false) => {
    setFeedback({ type, message, requiresReconnect });
    setTimeout(() => setFeedback(null), 6000);
  };

  const handleSendPublicReply = async (textOverride = null, approvedAiDraft = false) => {
    if (!selected) return;
    const message = String(textOverride ?? replyText).trim();
    if (!message) return;

    setSubmitting(true);
    try {
      const res = await fetch(`/api/comments/${selected.id}/reply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message, approvedAiDraft }),
      });
      const data = await res.json();
      if (!res.ok) {
        notifyUser("error", data.error || "Failed to publish public reply", Boolean(data.requiresReconnect));
      } else {
        setReplyText("");
        notifyUser("success", "Public reply published.");
        await loadComments(false);
      }
    } catch {
      notifyUser("error", "Network error while sending reply.");
    }
    setSubmitting(false);
  };

  const handleSendPrivateReply = async (confirmLiveAttempt = false) => {
    if (!selected) return;
    const message = privateReplyText.trim();
    if (!message) return;

    setSubmitting(true);
    try {
      const res = await fetch(`/api/comments/${selected.id}/private-reply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message, confirmLiveAttempt }),
      });
      const data = await res.json();
      if (!res.ok) {
        notifyUser("error", data.error || "Failed to send private reply", Boolean(data.requiresReconnect));
      } else {
        setPrivateReplyText("");
        setShowPrivateReplyBox(false);
        notifyUser("success", "Private reply sent.");
        await loadComments(false);
      }
    } catch {
      notifyUser("error", "Network error while sending private reply.");
    }
    setSubmitting(false);
  };

  const handleModerate = async (comment, action, confirmDelete = false) => {
    setSubmitting(true);
    try {
      const res = await fetch(`/api/comments/${comment.id}/moderate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, confirmDelete }),
      });
      const data = await res.json();
      if (!res.ok) {
        notifyUser("error", data.error || `Failed to ${action} comment`, Boolean(data.requiresReconnect));
      } else {
        setDeleteTarget(null);
        notifyUser("success", action === "delete" ? "Comment deleted." : `Comment ${action === "hide" ? "hidden" : "unhidden"}.`);
        if (action === "delete" && selectedId === comment.id) setSelectedId(null);
        await loadComments(false);
      }
    } catch {
      notifyUser("error", "Network error during moderation.");
    }
    setSubmitting(false);
  };

  const handleReconcileSubmit = async (e) => {
    e.preventDefault();
    if (!reconcileTarget) return;
    setSubmitting(true);
    try {
      const res = await fetch(`/api/comments/${reconcileTarget.id}/reconcile`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(reconcileForm),
      });
      const data = await res.json();
      if (!res.ok) {
        notifyUser("error", data.error || "Reconciliation failed");
      } else {
        setReconcileTarget(null);
        setReconcileForm({
          action: "remain_unresolved",
          reasonCode: "unable_to_verify",
          reason: "",
          evidence: "",
          recoveredMessageId: "",
          confirmed: false,
        });
        notifyUser("success", `Reconciliation recorded (${data.newState}).`);
        await loadComments(false);
      }
    } catch {
      notifyUser("error", "Network error during reconciliation.");
    }
    setSubmitting(false);
  };

  const handleSaveRule = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await fetch("/api/comments/rules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(ruleForm),
      });
      const data = await res.json();
      if (!res.ok) {
        notifyUser("error", data.error || "Failed to save rule");
      } else {
        notifyUser("success", "Comment automation rule saved.");
        setRuleForm({
          channel: "all",
          enabled: false,
          mode: "approval",
          keywords: "",
          public_reply_enabled: true,
          public_reply_template: "",
          private_reply_enabled: false,
          private_reply_template: "",
          use_ai_reply: true,
        });
        await loadRules();
      }
    } catch {
      notifyUser("error", "Network error saving rule.");
    }
    setSubmitting(false);
  };

  const handleDeleteRule = async (id) => {
    try {
      const res = await fetch(`/api/comments/rules?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      if (res.ok) await loadRules();
    } catch {}
  };

  return (
    <div
      className="comments-panel-root"
      style={{
        gridColumn: "1 / -1",
        display: "flex",
        flexDirection: "column",
        height: "100%",
        width: "100%",
        minWidth: 0,
        overflow: "hidden",
      }}
    >
      {/* Top Toolbar */}
      <div
        style={{
          padding: "12px 16px",
          borderBottom: "1px solid var(--border-subtle)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          flexWrap: "wrap",
          background: "var(--bg-secondary)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          {onBackToDMs && (
            <div
              style={{
                display: "inline-grid",
                gridTemplateColumns: "1fr 1fr",
                gap: 4,
                padding: 3,
                borderRadius: 8,
                background: "var(--bg-tertiary)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <button
                type="button"
                onClick={onBackToDMs}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 5,
                  padding: "5px 12px",
                  fontSize: 12,
                  fontWeight: 600,
                  borderRadius: 6,
                  border: "none",
                  cursor: "pointer",
                  background: "transparent",
                  color: "var(--text-tertiary)",
                }}
              >
                DMs
              </button>
              <button
                type="button"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 5,
                  padding: "5px 12px",
                  fontSize: 12,
                  fontWeight: 600,
                  borderRadius: 6,
                  border: "none",
                  cursor: "default",
                  background: "var(--bg-card)",
                  color: "var(--text-primary)",
                  boxShadow: "0 1px 2px rgba(0,0,0,0.25)",
                }}
              >
                <MessageSquare size={12} /> Comments
              </button>
            </div>
          )}
          <span
            style={{
              fontSize: 11.5,
              padding: "2px 8px",
              borderRadius: 6,
              background: "var(--bg-tertiary)",
              color: "var(--text-secondary)",
              fontWeight: 600,
              fontVariantNumeric: "tabular-nums",
            }}
          >
            {comments.length}
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <select
            className="form-input"
            style={{ width: "auto", padding: "5px 10px", fontSize: 12 }}
            value={channelFilter}
            onChange={(e) => setChannelFilter(e.target.value)}
            aria-label="Filter by channel"
          >
            <option value="all">All Platforms</option>
            <option value="instagram">Instagram</option>
            <option value="facebook">Facebook</option>
          </select>

          <select
            className="form-input"
            style={{ width: "auto", padding: "5px 10px", fontSize: 12 }}
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Filter by status"
          >
            <option value="all">All Comments</option>
            <option value="unanswered">Unanswered</option>
            <option value="needs_attention">Needs Attention</option>
            <option value="ai_handled">AI-Handled</option>
            <option value="reconciliation">Reconciliation Required</option>
            <option value="hidden">Hidden</option>
          </select>

          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setShowDiagnostics(!showDiagnostics)}
            title="Webhook & Page Diagnostics"
          >
            <Info size={13} /> Status
          </button>

          {canModerate && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                setShowRulesModal(true);
                loadRules();
              }}
            >
              <Settings size={13} /> Automation
            </button>
          )}

          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => loadComments(true)}
            title="Refresh"
          >
            <RefreshCw size={13} />
          </button>
        </div>
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div
          style={{
            padding: "10px 16px",
            background: feedback.type === "error" ? "rgba(237,66,69,0.12)" : "rgba(59,165,92,0.12)",
            borderBottom: "1px solid var(--border-subtle)",
            color: feedback.type === "error" ? "#ff8082" : "#3BA55C",
            fontSize: 12.5,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
          }}
        >
          <span>{feedback.message}</span>
          {feedback.requiresReconnect && (
            <a href="/dashboard/settings?tab=channels" className="btn btn-primary btn-sm" style={{ textDecoration: "none" }}>
              Reconnect Channel
            </a>
          )}
        </div>
      )}

      {/* 8-State Linked-Page Diagnostics Drawer */}
      {showDiagnostics && diagnostics && (
        <div
          style={{
            padding: "12px 16px",
            background: "var(--bg-tertiary)",
            borderBottom: "1px solid var(--border-subtle)",
            fontSize: 12,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8, marginBottom: 8 }}>
            <strong>Channel &amp; Webhook Diagnostics</strong>
            <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
              {commentsOAuthEnabled && (
                <>
                  <a href="/api/auth/meta-connect?platform=facebook&enable_comments=1" className="btn btn-secondary btn-sm" style={{ textDecoration: "none", fontSize: 11 }}>
                    Enable FB Comments
                  </a>
                  <a href="/api/auth/meta-connect?platform=instagram&enable_comments=1" className="btn btn-secondary btn-sm" style={{ textDecoration: "none", fontSize: 11 }}>
                    Enable IG Comments
                  </a>
                </>
              )}
              <button type="button" className="topbar-btn" style={{ width: 24, height: 24 }} onClick={() => setShowDiagnostics(false)}>
                <X size={13} />
              </button>
            </div>
          </div>
          <div style={{ color: "var(--text-secondary)", marginBottom: 6 }}>
            <strong>Status:</strong> {diagnostics.statusLabel}
            {diagnostics.error && <span style={{ color: "#ff8082", marginLeft: 8 }}>({diagnostics.error})</span>}
          </div>
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap", color: "var(--text-tertiary)", fontSize: 11 }}>
            <span>IG Connected: {diagnostics.instagramConnected ? "Yes" : "No"}</span>
            <span>FB Page Identified: {diagnostics.linkedPageIdentified ? "Yes" : "No"}</span>
            <span>Page Verified for IG: {diagnostics.linkedPageVerifiedForIg ? "Yes" : "Unverified"}</span>
            <span>Page Feed Subscribed: {diagnostics.pageFeedSubscribed ? "Yes" : "No"}</span>
            <span>IG Live Delivery: {diagnostics.endToEndIgDeliveryVerified ? "Verified" : "Not yet received"}</span>
          </div>
          {diagnostics.warning && (
            <div style={{ marginTop: 6, color: "var(--accent-orange)", fontSize: 11 }}>{diagnostics.warning}</div>
          )}
        </div>
      )}

      {migrationPending && (
        <div style={{ padding: 20, color: "var(--accent-orange)", fontSize: 13 }}>
          Migration <code>083_social_comments.sql</code> has not been applied to Supabase yet.
        </div>
      )}

      {/* Main Split View */}
      <div style={{ display: "flex", flex: 1, minHeight: 0, overflow: "hidden" }}>
        {/* Left: Comments List */}
        <div
          style={{
            width: 340,
            maxWidth: "100%",
            borderRight: "1px solid var(--border-subtle)",
            display: "flex",
            flexDirection: "column",
            minHeight: 0,
            flexShrink: 0,
          }}
        >
          <div style={{ padding: 10, borderBottom: "1px solid var(--border-subtle)" }}>
            <div style={{ position: "relative" }}>
              <Search size={13} style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", color: "var(--text-tertiary)" }} />
              <input
                type="text"
                className="form-input"
                placeholder="Search comments or author..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                style={{ paddingLeft: 30, fontSize: 12, margin: 0 }}
              />
            </div>
          </div>

          <div style={{ flex: 1, overflowY: "auto" }}>
            {loading ? (
              <div style={{ padding: 32, textAlign: "center", color: "var(--text-tertiary)" }}>
                <Loader2 size={20} className="spin" />
              </div>
            ) : comments.length === 0 ? (
              <div style={{ padding: 32, textAlign: "center", color: "var(--text-tertiary)", fontSize: 13 }}>
                No public comments yet.
              </div>
            ) : (
              comments.map((c) => {
                const isActive = c.id === selectedId;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => {
                      setSelectedId(c.id);
                      setShowPrivateReplyBox(false);
                    }}
                    style={{
                      width: "100%",
                      textAlign: "start",
                      padding: "12px 14px",
                      border: "none",
                      borderBottom: "1px solid var(--border-subtle)",
                      background: isActive ? "var(--bg-glass)" : "transparent",
                      cursor: "pointer",
                      color: "var(--text-primary)",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, marginBottom: 4 }}>
                      <span style={{ fontWeight: 600, fontSize: 12.5, display: "inline-flex", alignItems: "center", gap: 5 }}>
                        {c.channel === "instagram" ? <Camera size={12} color="#E1306C" /> : <Globe size={12} color="#1877F2" />}
                        {c.author_username || c.author_name || (c.channel === "instagram" ? "Instagram User" : "Facebook User")}
                      </span>
                      <span style={{ fontSize: 10.5, color: "var(--text-tertiary)" }}>{formatTime(c.comment_created_at || c.created_at)}</span>
                    </div>
                    <div
                      style={{
                        fontSize: 12,
                        color: "var(--text-secondary)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                        marginBottom: 6,
                      }}
                    >
                      {c.text || "(No text)"}
                    </div>
                    <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                      <span style={{ fontSize: 10, padding: "1px 6px", borderRadius: 4, background: "rgba(99,102,241,0.14)", color: "var(--accent-primary-light)", fontWeight: 600 }}>
                        Public Comment
                      </span>
                      {c.is_hidden && (
                        <span style={{ fontSize: 10, padding: "1px 6px", borderRadius: 4, background: "rgba(255,145,0,0.15)", color: "var(--accent-orange)" }}>
                          Hidden
                        </span>
                      )}
                      {c.automation_status === "escalated" && (
                        <span style={{ fontSize: 10, padding: "1px 6px", borderRadius: 4, background: "rgba(237,66,69,0.15)", color: "#ff8082" }}>
                          Escalated
                        </span>
                      )}
                      {c.private_reply_state === "reconciliation_required" && (
                        <span style={{ fontSize: 10, padding: "1px 6px", borderRadius: 4, background: "rgba(255,145,0,0.2)", color: "var(--accent-orange)" }}>
                          Reconcile DM
                        </span>
                      )}
                      {c.reply_status === "replied" && (
                        <span style={{ fontSize: 10, padding: "1px 6px", borderRadius: 4, background: "rgba(59,165,92,0.15)", color: "#3BA55C" }}>
                          Replied
                        </span>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Right: Selected Comment Detail & Controls */}
        <div style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0, overflowY: "auto", padding: 20 }}>
          {!selected ? (
            <div style={{ margin: "auto", textAlign: "center", color: "var(--text-tertiary)", fontSize: 13 }}>
              Select a public comment to review, reply, or moderate.
            </div>
          ) : (
            <div style={{ maxWidth: 760, width: "100%", display: "flex", flexDirection: "column", gap: 16 }}>
              {/* Header */}
              <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <span style={{ fontWeight: 700, fontSize: 15 }}>
                      {selected.author_username || selected.author_name || (selected.channel === "instagram" ? "Instagram User" : "Facebook User")}
                    </span>
                    <span style={{ fontSize: 11, padding: "2px 8px", borderRadius: 6, background: "rgba(99,102,241,0.14)", color: "var(--accent-primary-light)", fontWeight: 600 }}>
                      Public {selected.channel === "instagram" ? "Instagram" : "Facebook"} Comment
                    </span>
                    {selected.ai_classification && (
                      <span style={{ fontSize: 11, padding: "2px 8px", borderRadius: 6, background: "var(--bg-tertiary)", color: "var(--text-secondary)" }}>
                        {selected.ai_classification.replace(/_/g, " ")}
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: 11.5, color: "var(--text-tertiary)", marginTop: 4 }}>
                    {formatTime(selected.comment_created_at || selected.created_at)}
                    {selected.external_media_id && ` · Media: ${selected.external_media_id}`}
                    {selected.external_post_id && ` · Post: ${selected.external_post_id}`}
                    {selected.external_parent_comment_id && ` · Reply to: ${selected.external_parent_comment_id}`}
                  </div>
                </div>

                {/* Explicit Moderation Controls (Owner/Admin only) */}
                {canModerate && (
                  <div style={{ display: "flex", gap: 6 }}>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={submitting}
                      onClick={() => handleModerate(selected, selected.is_hidden ? "unhide" : "hide")}
                    >
                      {selected.is_hidden ? <><Eye size={13} /> Unhide</> : <><EyeOff size={13} /> Hide</>}
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      style={{ color: "var(--accent-red)" }}
                      disabled={submitting}
                      onClick={() => setDeleteTarget(selected)}
                    >
                      <Trash2 size={13} /> Delete
                    </button>
                  </div>
                )}
              </div>

              {/* Comment Body */}
              <div
                style={{
                  padding: 16,
                  borderRadius: 12,
                  background: "var(--bg-secondary)",
                  border: "1px solid var(--border-subtle)",
                  fontSize: 14,
                  lineHeight: 1.6,
                }}
              >
                {selected.text}
              </div>

              {/* Ambiguous Private Reply Reconciliation Banner */}
              {selected.private_reply_state === "reconciliation_required" && (
                <div
                  style={{
                    padding: 12,
                    borderRadius: 10,
                    background: "rgba(255,145,0,0.1)",
                    border: "1px solid rgba(255,145,0,0.3)",
                    fontSize: 12.5,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                    flexWrap: "wrap",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <AlertTriangle size={15} color="var(--accent-orange)" />
                    <span>
                      Private reply delivery outcome is unconfirmed. Automatic resending is blocked.
                      {selected.private_reply_error ? ` (${selected.private_reply_error})` : ""}
                    </span>
                  </div>
                  {canReconcile && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => setReconcileTarget(selected)}
                    >
                      Reconcile
                    </button>
                  )}
                </div>
              )}

              {/* AI Suggested Reply Approval Box */}
              {selected.ai_suggested_reply && selected.reply_status !== "replied" && (
                <div
                  style={{
                    padding: 14,
                    borderRadius: 10,
                    background: "rgba(99,102,241,0.08)",
                    border: "1px solid rgba(99,102,241,0.25)",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5, fontWeight: 700, color: "var(--accent-primary-light)", marginBottom: 6 }}>
                    <Bot size={13} /> AI Suggested Public Reply
                    {selected.automation_status === "escalated" && (
                      <span style={{ color: "#ff8082", marginLeft: 6 }}>(Escalated — manual review required)</span>
                    )}
                  </div>
                  <div style={{ fontSize: 13, marginBottom: 10 }}>{selected.ai_suggested_reply}</div>
                  <div style={{ display: "flex", gap: 8 }}>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={submitting}
                      onClick={() => handleSendPublicReply(selected.ai_suggested_reply, true)}
                    >
                      <CheckCircle size={13} /> Approve &amp; Send
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => setReplyText(selected.ai_suggested_reply)}
                    >
                      Edit in Composer
                    </button>
                  </div>
                </div>
              )}

              {/* Existing Public Replies Thread */}
              {Array.isArray(selected.replies) && selected.replies.length > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <div style={{ fontSize: 11.5, fontWeight: 600, color: "var(--text-tertiary)" }}>Public Replies</div>
                  {selected.replies.map((rep) => (
                    <div
                      key={rep.id}
                      style={{
                        padding: 12,
                        borderRadius: 10,
                        background: "var(--bg-glass)",
                        border: "1px solid var(--border-subtle)",
                        marginInlineStart: 16,
                      }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "var(--text-tertiary)", marginBottom: 4 }}>
                        <span>{rep.reply_source.replace(/_/g, " ")}</span>
                        <span>{formatTime(rep.sent_at || rep.created_at)}</span>
                      </div>
                      <div style={{ fontSize: 13 }}>{rep.text}</div>
                    </div>
                  ))}
                </div>
              )}

              {/* Public Reply Composer */}
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <label style={{ fontSize: 12, fontWeight: 600, color: "var(--text-secondary)" }}>
                  Public Reply (visible on {selected.channel === "instagram" ? "Instagram" : "Facebook"})
                </label>
                <div style={{ display: "flex", gap: 8 }}>
                  <input
                    type="text"
                    className="form-input"
                    placeholder="Write a public reply (never include private order info)..."
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        handleSendPublicReply();
                      }
                    }}
                    style={{ flex: 1, margin: 0 }}
                  />
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={submitting || !replyText.trim()}
                    onClick={() => handleSendPublicReply()}
                  >
                    {submitting ? <Loader2 size={14} className="spin" /> : <Send size={14} />} Reply
                  </button>
                </div>
              </div>

              {/* Private Reply Section */}
              <div
                style={{
                  padding: 14,
                  borderRadius: 10,
                  background: "var(--bg-secondary)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5, fontWeight: 600 }}>
                    <Mail size={14} /> Private Reply (DM)
                    <span style={{ fontSize: 11, color: "var(--text-tertiary)", fontWeight: 400 }}>
                      · {selected.private_reply_eligibility?.label || selected.private_reply_state}
                    </span>
                  </div>
                  {(selected.private_reply_eligibility?.eligible || selected.private_reply_eligibility?.manualAllowed) && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => {
                        setShowPrivateReplyBox(!showPrivateReplyBox);
                        if (!privateReplyText && selected.ai_suggested_private_reply) {
                          setPrivateReplyText(selected.ai_suggested_private_reply);
                        }
                      }}
                    >
                      {showPrivateReplyBox ? "Cancel" : "Send Private Reply"}
                    </button>
                  )}
                </div>

                {showPrivateReplyBox && (
                  <div style={{ marginTop: 10, display: "flex", gap: 8 }}>
                    <input
                      type="text"
                      className="form-input"
                      placeholder="Write 1x private message to commenter..."
                      value={privateReplyText}
                      onChange={(e) => setPrivateReplyText(e.target.value)}
                      style={{ flex: 1, margin: 0 }}
                    />
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={submitting || !privateReplyText.trim()}
                      onClick={() =>
                        handleSendPrivateReply(
                          selected.private_reply_eligibility?.reason === "live_comment_eligibility_unknown"
                        )
                      }
                    >
                      <Lock size={13} /> Send DM
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && setDeleteTarget(null)}>
          <div className="modal" style={{ maxWidth: 420 }}>
            <div className="modal-header">
              <h3 style={{ color: "var(--accent-red)" }}>Delete Comment</h3>
              <button type="button" className="modal-close" onClick={() => setDeleteTarget(null)}><X size={18} /></button>
            </div>
            <div className="modal-body">
              <p style={{ fontSize: 13, lineHeight: 1.6 }}>
                Permanently delete this comment on {deleteTarget.channel === "instagram" ? "Instagram" : "Facebook"}?
                This action cannot be undone and immediately clears stored comment text and author information in Sellora.
              </p>
            </div>
            <div className="modal-footer">
              <button type="button" className="btn btn-secondary" onClick={() => setDeleteTarget(null)}>Cancel</button>
              <button
                type="button"
                className="btn btn-primary"
                style={{ background: "var(--accent-red)", border: "none" }}
                disabled={submitting}
                onClick={() => handleModerate(deleteTarget, "delete", true)}
              >
                Confirm Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Owner/Admin Private-Reply Reconciliation Modal */}
      {reconcileTarget && (
        <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && setReconcileTarget(null)}>
          <div className="modal" style={{ maxWidth: 480 }}>
            <div className="modal-header">
              <h3>Reconcile Private Reply</h3>
              <button type="button" className="modal-close" onClick={() => setReconcileTarget(null)}><X size={18} /></button>
            </div>
            <form onSubmit={handleReconcileSubmit}>
              <div className="modal-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                <div style={{ fontSize: 12, color: "var(--accent-orange)", padding: 10, borderRadius: 8, background: "rgba(255,145,0,0.08)" }}>
                  <ShieldAlert size={13} style={{ display: "inline", verticalAlign: "middle", marginRight: 6 }} />
                  Do not paste customer names, phone numbers, emails, or message content into audit fields.
                </div>

                <div className="form-group">
                  <label className="form-label">Decision</label>
                  <select
                    className="form-input"
                    value={reconcileForm.action}
                    onChange={(e) => setReconcileForm((p) => ({ ...p, action: e.target.value }))}
                  >
                    <option value="mark_sent">Mark Sent (delivery confirmed)</option>
                    <option value="mark_not_sent">Mark Not Sent (non-delivery confirmed)</option>
                    <option value="remain_unresolved">Remain Unresolved (keep blocked)</option>
                  </select>
                </div>

                <div className="form-group">
                  <label className="form-label">Reason Category</label>
                  <select
                    className="form-input"
                    value={reconcileForm.reasonCode}
                    onChange={(e) => setReconcileForm((p) => ({ ...p, reasonCode: e.target.value }))}
                  >
                    {REASON_CODES.map((rc) => (
                      <option key={rc.value} value={rc.value}>{rc.label}</option>
                    ))}
                  </select>
                </div>

                <div className="form-group">
                  <label className="form-label">Reason * (max 300 chars)</label>
                  <input
                    type="text"
                    className="form-input"
                    maxLength={300}
                    required
                    value={reconcileForm.reason}
                    onChange={(e) => setReconcileForm((p) => ({ ...p, reason: e.target.value }))}
                    placeholder="Brief operational explanation without customer PII"
                  />
                </div>

                {reconcileForm.action === "mark_sent" && (
                  <div className="form-group">
                    <label className="form-label">Recovered Meta Message ID (optional)</label>
                    <input
                      type="text"
                      className="form-input"
                      value={reconcileForm.recoveredMessageId}
                      onChange={(e) => setReconcileForm((p) => ({ ...p, recoveredMessageId: e.target.value }))}
                      placeholder="mid...."
                    />
                  </div>
                )}

                <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={reconcileForm.confirmed}
                    onChange={(e) => setReconcileForm((p) => ({ ...p, confirmed: e.target.checked }))}
                  />
                  I confirm this reconciliation decision will be recorded in the immutable audit log.
                </label>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setReconcileTarget(null)}>Cancel</button>
                <button type="submit" className="btn btn-primary" disabled={submitting || !reconcileForm.confirmed}>
                  Save Reconciliation
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Owner/Admin Comment Automation Rules Modal */}
      {showRulesModal && (
        <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && setShowRulesModal(false)}>
          <div className="modal" style={{ maxWidth: 560 }}>
            <div className="modal-header">
              <h3>Comment Automation Rules</h3>
              <button type="button" className="modal-close" onClick={() => setShowRulesModal(false)}><X size={18} /></button>
            </div>
            <div className="modal-body" style={{ maxHeight: "70vh", overflowY: "auto", display: "flex", flexDirection: "column", gap: 16 }}>
              <p style={{ fontSize: 12, color: "var(--text-tertiary)", margin: 0 }}>
                Automation is disabled by default. Complaints, legal threats, refund requests, and low-confidence comments always escalate to human review.
              </p>

              <form onSubmit={handleSaveRule} style={{ display: "flex", flexDirection: "column", gap: 10, padding: 12, borderRadius: 10, background: "var(--bg-glass)" }}>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                  <select className="form-input" value={ruleForm.channel} onChange={(e) => setRuleForm((p) => ({ ...p, channel: e.target.value }))}>
                    <option value="all">Instagram &amp; Facebook</option>
                    <option value="instagram">Instagram only</option>
                    <option value="facebook">Facebook only</option>
                  </select>
                  <select className="form-input" value={ruleForm.mode} onChange={(e) => setRuleForm((p) => ({ ...p, mode: e.target.value }))}>
                    <option value="approval">Human Approval Mode</option>
                    <option value="auto">Automatic Reply Mode</option>
                  </select>
                </div>
                <input
                  type="text"
                  className="form-input"
                  placeholder="Trigger keywords (comma-separated, e.g. price, بكام, details)"
                  value={ruleForm.keywords}
                  onChange={(e) => setRuleForm((p) => ({ ...p, keywords: e.target.value }))}
                />
                <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5 }}>
                  <input type="checkbox" checked={ruleForm.enabled} onChange={(e) => setRuleForm((p) => ({ ...p, enabled: e.target.checked }))} />
                  Enable this rule immediately
                </label>
                <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5 }}>
                  <input type="checkbox" checked={ruleForm.private_reply_enabled} onChange={(e) => setRuleForm((p) => ({ ...p, private_reply_enabled: e.target.checked }))} />
                  Send eligible 1x Private Reply (Comment-to-DM)
                </label>
                <button type="submit" className="btn btn-primary btn-sm" disabled={submitting}>
                  <Plus size={13} /> Save Rule
                </button>
              </form>

              {rules.length > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {rules.map((r) => (
                    <div key={r.id} style={{ padding: 10, borderRadius: 8, border: "1px solid var(--border-subtle)", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                      <div style={{ fontSize: 12 }}>
                        <strong>{r.channel.toUpperCase()}</strong> · {r.mode} · {r.enabled ? "Active" : "Paused"}
                        {Array.isArray(r.keywords) && r.keywords.length > 0 && (
                          <div style={{ fontSize: 11, color: "var(--text-tertiary)" }}>Keywords: {r.keywords.join(", ")}</div>
                        )}
                      </div>
                      <button type="button" className="topbar-btn" style={{ color: "var(--accent-red)" }} onClick={() => handleDeleteRule(r.id)}>
                        <Trash2 size={13} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
