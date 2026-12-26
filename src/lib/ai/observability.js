/**
 * Unified Agent Observability & Execution Tracing Service
 *
 * Powers both:
 *  - Merchant & Admin Observability (execution traces, tool logs, error monitoring, conversation timelines)
 *  - Agent Performance Analytics (single shared event store — zero duplicate event systems)
 *
 * Security Guarantees:
 *  - Recursively redacts API keys, tokens, passwords, payment card numbers, and JWTs.
 *  - Never stores internal system prompts or raw private reasoning.
 *  - Deduplicates traces via `idempotency_key` so webhook retries never double-count.
 *  - Non-blocking: failures are logged but never interrupt customer-facing replies.
 */

import { createClient } from "@supabase/supabase-js";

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

const SENSITIVE_KEY_REGEX = /(token|secret|password|passcode|api_?key|authorization|cookie|cvv|cvc|card_?number|pin|system_?prompt)/i;
const SENSITIVE_STRING_PATTERNS = [
  /enc:v1:[A-Za-z0-9+/=._-]+/g,
  /\b(sk-[A-Za-z0-9_-]{16,}|gsk_[A-Za-z0-9_-]{16,}|EAA[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,})\b/g,
  /\b(?:\d[ -]*?){13,19}\b/g,
];

/**
 * Recursively redact sensitive keys and credential patterns from metadata objects.
 */
export function redactSensitiveMetadata(value, depth = 0) {
  if (depth > 4) return "[truncated]";
  if (value === null || value === undefined) return value;

  if (typeof value === "string") {
    let clean = value;
    for (const pattern of SENSITIVE_STRING_PATTERNS) {
      clean = clean.replace(pattern, "[REDACTED]");
    }
    return clean.length > 300 ? clean.slice(0, 300) + "…" : clean;
  }

  if (typeof value === "number" || typeof value === "boolean") {
    return value;
  }

  if (Array.isArray(value)) {
    return value.slice(0, 10).map((item) => redactSensitiveMetadata(item, depth + 1));
  }

  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEY_REGEX.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactSensitiveMetadata(v, depth + 1);
      }
    }
    return out;
  }

  return String(value);
}

/**
 * Estimate LLM inference cost in USD based on provider/model and token counts.
 * Returns 0 for free-tier models.
 */
export function estimateLlmCostUsd({ provider = "", model = "", promptTokens = 0, completionTokens = 0 }) {
  const m = `${provider} ${model}`.toLowerCase();
  if (m.includes(":free") || m.includes("openrouter/free") || m.includes("guard") || m.includes("router")) {
    return 0;
  }

  // Approximate per-1M token pricing (USD)
  let inputPer1M = 0.25;
  let outputPer1M = 0.75;

  if (m.includes("gpt-4o-mini") || m.includes("gemini-2.5-flash") || m.includes("gemini-1.5-flash")) {
    inputPer1M = 0.15;
    outputPer1M = 0.60;
  } else if (m.includes("gpt-4o") || m.includes("claude-3.5") || m.includes("claude-3-7")) {
    inputPer1M = 2.50;
    outputPer1M = 10.00;
  } else if (m.includes("groq") || m.includes("llama")) {
    inputPer1M = 0.10;
    outputPer1M = 0.30;
  }

  const cost = (Number(promptTokens) / 1_000_000) * inputPer1M + (Number(completionTokens) / 1_000_000) * outputPer1M;
  return Number(cost.toFixed(6));
}

/**
 * Classify an error message into a standard observability error category & severity.
 */
export function classifyAgentError(errorMessage = "", context = {}) {
  const msg = String(errorMessage || "").toLowerCase();
  if (context.securityBlocked) return { category: "security_block", severity: "warning" };
  if (/timeout|timed out|abort/i.test(msg)) return { category: "timeout", severity: "error" };
  if (/rate.?limit|429|quota|provider|model|openrouter|groq|openai/i.test(msg)) return { category: "llm_failure", severity: "error" };
  if (/supabase|postgres|database|pgrst|relation|column/i.test(msg)) return { category: "db_error", severity: "critical" };
  if (/webhook|signature|hmac/i.test(msg)) return { category: "webhook_failure", severity: "error" };
  if (/send|delivery|190|meta/i.test(msg)) return { category: "delivery_failure", severity: "error" };
  if (context.toolFailure) return { category: "tool_failure", severity: "warning" };
  return { category: "unexpected_agent_error", severity: "error" };
}

/**
 * Persist an execution trace and associated redacted tool logs.
 * Deduplicated via `(account_id, idempotency_key)` when `idempotencyKey` is provided.
 */
export async function recordAgentExecutionTrace({
  accountId,
  conversationId = null,
  customerId = null,
  idempotencyKey = null,
  channel = "unknown",
  agentName = "sales",
  routerIntent = null,
  routingSource = "deterministic",
  handoffFrom = null,
  handoffTo = null,
  provider = null,
  model = null,
  latencyMs = 0,
  tokenUsage = null,
  toolLogs = [],
  escalated = false,
  escalationReason = null,
  orderCreated = false,
  orderId = null,
  orderRevenue = 0,
  couponUsed = false,
  resolutionStatus = "open",
  errorCategory = null,
  errorSeverity = null,
  errorMessage = null,
  timeline = [],
  retrievalLatencyMs = 0,
  memoriesRetrievedCount = 0,
  usedVectorSearch = false,
  hallucinationGuardTriggered = false,
  personalizationUsed = false,
}) {
  if (!accountId) return { success: false, error: "accountId required" };

  try {
    const supabase = getSupabase();

    // Idempotency check if key provided
    if (idempotencyKey) {
      const { data: existing } = await supabase
        .from("agent_execution_traces")
        .select("id")
        .eq("account_id", accountId)
        .eq("idempotency_key", idempotencyKey)
        .maybeSingle();

      if (existing?.id) {
        return { success: true, duplicate: true, traceId: existing.id };
      }
    }

    const promptTokens = Number(tokenUsage?.inputTokens ?? tokenUsage?.promptTokens ?? 0) || 0;
    const completionTokens = Number(tokenUsage?.outputTokens ?? tokenUsage?.completionTokens ?? 0) || 0;
    const totalTokens = Number(tokenUsage?.totalTokens ?? promptTokens + completionTokens) || 0;
    const estimatedCostUsd = estimateLlmCostUsd({ provider, model, promptTokens, completionTokens });

    const safeToolLogs = (toolLogs || []).map((t) => ({
      tool_name: String(t.toolName || t.tool_name || "unknown"),
      status: ["success", "error", "blocked"].includes(t.status) ? t.status : "success",
      duration_ms: Number(t.durationMs ?? t.duration_ms ?? 0) || 0,
      input_metadata: redactSensitiveMetadata(t.inputMetadata ?? t.args ?? {}),
      output_metadata: redactSensitiveMetadata(t.outputMetadata ?? t.result ?? {}),
      error_category: t.errorCategory || null,
    }));

    const toolFailuresCount = safeToolLogs.filter((t) => t.status !== "success").length;

    const baseTracePayload = {
      account_id: accountId,
      conversation_id: conversationId,
      customer_id: customerId,
      idempotency_key: idempotencyKey,
      channel,
      agent_name: agentName,
      router_intent: routerIntent,
      routing_source: routingSource,
      handoff_from: handoffFrom,
      handoff_to: handoffTo,
      provider,
      model,
      latency_ms: Math.max(0, Math.round(Number(latencyMs) || 0)),
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: totalTokens,
      estimated_cost_usd: estimatedCostUsd,
      tool_calls_count: safeToolLogs.length,
      tool_failures_count: toolFailuresCount,
      escalated: Boolean(escalated),
      escalation_reason: escalationReason ? redactSensitiveMetadata(escalationReason) : null,
      order_created: Boolean(orderCreated),
      order_id: orderId,
      order_revenue: Number(orderRevenue) || 0,
      coupon_used: Boolean(couponUsed),
      resolution_status: resolutionStatus,
      error_category: errorCategory,
      error_severity: errorSeverity,
      error_message: errorMessage ? redactSensitiveMetadata(errorMessage) : null,
      timeline: redactSensitiveMetadata(timeline),
    };

    const richTracePayload = {
      ...baseTracePayload,
      retrieval_latency_ms: Math.max(0, Math.round(Number(retrievalLatencyMs) || 0)),
      memories_retrieved_count: Math.max(0, Math.round(Number(memoriesRetrievedCount) || 0)),
      used_vector_search: Boolean(usedVectorSearch),
      hallucination_guard_triggered: Boolean(hallucinationGuardTriggered),
      personalization_used: Boolean(personalizationUsed),
    };

    let { data: trace, error } = await supabase
      .from("agent_execution_traces")
      .insert(richTracePayload)
      .select("id")
      .single();

    if (error && /column .* does not exist|schema cache/i.test(error.message || "")) {
      const retry = await supabase
        .from("agent_execution_traces")
        .insert(baseTracePayload)
        .select("id")
        .single();
      trace = retry.data;
      error = retry.error;
    }

    if (error || !trace) {
      return { success: false, error: error?.message || "Failed to insert trace" };
    }

    if (safeToolLogs.length > 0) {
      await supabase.from("agent_tool_logs").insert(
        safeToolLogs.map((t) => ({
          ...t,
          trace_id: trace.id,
          account_id: accountId,
          conversation_id: conversationId,
          agent_name: agentName,
        }))
      );
    }

    return { success: true, duplicate: false, traceId: trace.id };
  } catch (err) {
    console.warn("[Observability] recordAgentExecutionTrace warning:", err.message);
    return { success: false, error: err.message };
  }
}

/**
 * Retrieve merchant-scoped Conversation Intelligence Timeline (traces + tool logs).
 */
export async function getConversationTimeline({ accountId, conversationId, limit = 30 }) {
  if (!accountId || !conversationId) return { traces: [], toolLogs: [] };

  const supabase = getSupabase();
  const [tracesRes, toolsRes] = await Promise.all([
    supabase
      .from("agent_execution_traces")
      .select("*")
      .eq("account_id", accountId)
      .eq("conversation_id", conversationId)
      .order("created_at", { ascending: true })
      .limit(limit),
    supabase
      .from("agent_tool_logs")
      .select("*")
      .eq("account_id", accountId)
      .eq("conversation_id", conversationId)
      .order("created_at", { ascending: true })
      .limit(limit * 4),
  ]);

  return {
    traces: tracesRes?.data || [],
    toolLogs: toolsRes?.data || [],
  };
}

/**
 * Administrator-only cross-system observability summary.
 * MUST ONLY be called after verifying admin authorization.
 */
export async function getAdminSystemObservability({ days = 7 } = {}) {
  const since = new Date(Date.now() - Math.max(1, Number(days) || 7) * 86400 * 1000).toISOString();
  const supabase = getSupabase();

  const [tracesRes, toolLogsRes] = await Promise.all([
    supabase
      .from("agent_execution_traces")
      .select("id, account_id, agent_name, provider, latency_ms, total_tokens, estimated_cost_usd, tool_calls_count, tool_failures_count, escalated, error_category, error_severity, error_message, created_at")
      .gte("created_at", since)
      .order("created_at", { ascending: false })
      .limit(2000),
    supabase
      .from("agent_tool_logs")
      .select("tool_name, agent_name, status, duration_ms, error_category, created_at")
      .gte("created_at", since)
      .order("created_at", { ascending: false })
      .limit(2000),
  ]);

  const traces = tracesRes?.data || [];
  const toolLogs = toolLogsRes?.data || [];

  const totalExecutions = traces.length;
  const errorTraces = traces.filter((t) => t.error_category);
  const errorDistribution = {};
  const providerStats = {};
  const latencies = [];

  let totalTokens = 0;
  let totalCostUsd = 0;

  for (const t of traces) {
    if (t.latency_ms > 0) latencies.push(t.latency_ms);
    totalTokens += Number(t.total_tokens) || 0;
    totalCostUsd += Number(t.estimated_cost_usd) || 0;

    if (t.error_category) {
      errorDistribution[t.error_category] = (errorDistribution[t.error_category] || 0) + 1;
    }

    const prov = t.provider || "unknown";
    if (!providerStats[prov]) {
      providerStats[prov] = { provider: prov, calls: 0, errors: 0, avgLatencyMs: 0, _latSum: 0 };
    }
    providerStats[prov].calls++;
    if (t.error_category === "llm_failure" || t.error_category === "timeout") {
      providerStats[prov].errors++;
    }
    providerStats[prov]._latSum += Number(t.latency_ms) || 0;
  }

  for (const p of Object.values(providerStats)) {
    p.avgLatencyMs = p.calls > 0 ? Math.round(p._latSum / p.calls) : 0;
    p.reliabilityPct = p.calls > 0 ? Number((((p.calls - p.errors) / p.calls) * 100).toFixed(1)) : 100;
    delete p._latSum;
  }

  latencies.sort((a, b) => a - b);
  const avgLatencyMs = latencies.length > 0 ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : 0;
  const p95LatencyMs = latencies.length > 0 ? latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * 0.95))] : 0;

  const toolStats = {};
  for (const l of toolLogs) {
    if (!toolStats[l.tool_name]) {
      toolStats[l.tool_name] = { toolName: l.tool_name, total: 0, failures: 0, avgDurationMs: 0, _durSum: 0 };
    }
    toolStats[l.tool_name].total++;
    if (l.status !== "success") toolStats[l.tool_name].failures++;
    toolStats[l.tool_name]._durSum += Number(l.duration_ms) || 0;
  }
  for (const ts of Object.values(toolStats)) {
    ts.avgDurationMs = ts.total > 0 ? Math.round(ts._durSum / ts.total) : 0;
    ts.failureRatePct = ts.total > 0 ? Number(((ts.failures / ts.total) * 100).toFixed(1)) : 0;
    delete ts._durSum;
  }

  return {
    periodDays: days,
    totalExecutions,
    activeTenants: new Set(traces.map((t) => t.account_id)).size,
    errorCount: errorTraces.length,
    errorRatePct: totalExecutions > 0 ? Number(((errorTraces.length / totalExecutions) * 100).toFixed(2)) : 0,
    avgLatencyMs,
    p95LatencyMs,
    totalTokens,
    estimatedCostUsd: Number(totalCostUsd.toFixed(4)),
    errorDistribution,
    providers: Object.values(providerStats).sort((a, b) => b.calls - a.calls),
    tools: Object.values(toolStats).sort((a, b) => b.failures - a.failures || b.total - a.total),
    recentErrors: errorTraces.slice(0, 20),
  };
}
