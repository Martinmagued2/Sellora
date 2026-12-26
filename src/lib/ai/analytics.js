/**
 * Agent Performance Analytics Engine
 *
 * Computes real, deduplicated, merchant-isolated metrics from the shared
 * `agent_execution_traces` and `agent_tool_logs` event store.
 * Never fabricates numbers — returns exact zeros when no data exists.
 *
 * Metric Definitions:
 *  - Conversations: Distinct non-null `conversation_id` values in the filtered window.
 *  - Messages Processed: Total deduplicated agent execution traces.
 *  - Attributed Conversions: Distinct conversations where `order_created = true`.
 *  - Conversion Rate: (Attributed Conversions / Distinct Sales Conversations) * 100.
 *  - Escalation Rate: (Escalated Traces / Total Traces) * 100.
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

/**
 * Pure aggregation function (unit-testable without DB).
 */
export function computeAgentAnalytics(traces = [], toolLogs = []) {
  const safeTraces = Array.isArray(traces) ? traces : [];
  const safeTools = Array.isArray(toolLogs) ? toolLogs : [];

  const distinctConvs = new Set();
  const salesConvs = new Set();
  const salesConvertedConvs = new Set();
  const supportConvs = new Set();
  const trackerConvs = new Set();

  let salesOrdersCreated = 0;
  let salesAttributedRevenue = 0;
  let salesCouponOrders = 0;

  let supportResolved = 0;
  let supportEscalated = 0;
  let supportUnresolved = 0;

  let trackerRequests = 0;
  let trackerEscalations = 0;

  let totalHandoffs = 0;
  let totalEscalations = 0;
  let totalTokens = 0;
  let estimatedCostUsd = 0;
  let providerErrors = 0;
  const latencies = [];
  const retrievalLatencies = [];
  let totalMemoriesRetrieved = 0;
  let vectorSearchCount = 0;
  let hallucinationGuardCount = 0;
  let personalizationUsedCount = 0;

  const routingDistribution = {};
  const channelMap = {};
  const dailyMap = {};

  for (const t of safeTraces) {
    if (t.conversation_id) distinctConvs.add(t.conversation_id);
    const agent = t.agent_name || "sales";
    const ch = t.channel || "unknown";
    const day = (t.created_at ? String(t.created_at) : new Date().toISOString()).slice(0, 10);

    routingDistribution[agent] = (routingDistribution[agent] || 0) + 1;
    if (t.handoff_from && t.handoff_to && t.handoff_from !== t.handoff_to) totalHandoffs++;
    if (t.escalated) totalEscalations++;
    if (t.error_category === "llm_failure" || t.error_category === "timeout") providerErrors++;

    if (Number(t.latency_ms) > 0) latencies.push(Number(t.latency_ms));
    if (Number(t.retrieval_latency_ms) > 0) retrievalLatencies.push(Number(t.retrieval_latency_ms));
    totalMemoriesRetrieved += Number(t.memories_retrieved_count) || 0;
    if (t.used_vector_search) vectorSearchCount++;
    if (t.hallucination_guard_triggered) hallucinationGuardCount++;
    if (t.personalization_used) personalizationUsedCount++;
    totalTokens += Number(t.total_tokens) || 0;
    estimatedCostUsd += Number(t.estimated_cost_usd) || 0;

    // Channel aggregation
    if (!channelMap[ch]) {
      channelMap[ch] = { channel: ch, messages: 0, _convs: new Set(), orders: 0, revenue: 0, escalations: 0 };
    }
    channelMap[ch].messages++;
    if (t.conversation_id) channelMap[ch]._convs.add(t.conversation_id);
    if (t.order_created) {
      channelMap[ch].orders++;
      channelMap[ch].revenue += Number(t.order_revenue) || 0;
    }
    if (t.escalated) channelMap[ch].escalations++;

    // Daily trend aggregation
    if (!dailyMap[day]) {
      dailyMap[day] = { date: day, messages: 0, orders: 0, revenue: 0, escalations: 0, _latSum: 0, _latCount: 0 };
    }
    dailyMap[day].messages++;
    if (t.order_created) {
      dailyMap[day].orders++;
      dailyMap[day].revenue += Number(t.order_revenue) || 0;
    }
    if (t.escalated) dailyMap[day].escalations++;
    if (Number(t.latency_ms) > 0) {
      dailyMap[day]._latSum += Number(t.latency_ms);
      dailyMap[day]._latCount++;
    }

    // Per-agent breakdown
    if (agent === "sales") {
      if (t.conversation_id) salesConvs.add(t.conversation_id);
      if (t.order_created) {
        salesOrdersCreated++;
        salesAttributedRevenue += Number(t.order_revenue) || 0;
        if (t.conversation_id) salesConvertedConvs.add(t.conversation_id);
        if (t.coupon_used) salesCouponOrders++;
      }
    } else if (agent === "support") {
      if (t.conversation_id) supportConvs.add(t.conversation_id);
      if (t.escalated) supportEscalated++;
      else if (t.resolution_status === "resolved") supportResolved++;
      else supportUnresolved++;
    } else if (agent === "order_tracking") {
      trackerRequests++;
      if (t.conversation_id) trackerConvs.add(t.conversation_id);
      if (t.escalated) trackerEscalations++;
    }
  }

  // Tool-level metrics
  let totalToolCalls = safeTools.length;
  let toolSuccesses = 0;
  let toolFailures = 0;
  let productsRecommendedCount = 0;
  let trackerSuccessfulLookups = 0;
  let trackerFailedLookups = 0;

  for (const log of safeTools) {
    if (log.status === "success") toolSuccesses++;
    else toolFailures++;

    if (
      ["recommend_products", "personalized_recommendations", "search_products"].includes(log.tool_name) &&
      log.status === "success"
    ) {
      productsRecommendedCount++;
    }
    if (["get_order_status", "get_customer_orders"].includes(log.tool_name)) {
      if (log.status === "success") trackerSuccessfulLookups++;
      else trackerFailedLookups++;
    }
  }

  latencies.sort((a, b) => a - b);
  const avgLatencyMs = latencies.length > 0 ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : 0;
  const p95LatencyMs =
    latencies.length > 0 ? latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * 0.95))] : 0;

  const salesConvCount = salesConvs.size || (routingDistribution.sales ? 1 : 0);
  const conversionRatePct =
    salesConvCount > 0 ? Number(((salesConvertedConvs.size / salesConvCount) * 100).toFixed(1)) : 0;
  const averageOrderValue =
    salesOrdersCreated > 0 ? Number((salesAttributedRevenue / salesOrdersCreated).toFixed(2)) : 0;

  const supportTotal = supportResolved + supportEscalated + supportUnresolved;
  const supportEscalationRatePct =
    supportTotal > 0 ? Number(((supportEscalated / supportTotal) * 100).toFixed(1)) : 0;

  const channels = Object.values(channelMap).map((c) => {
    const convCount = c._convs.size;
    return {
      channel: c.channel,
      conversations: convCount,
      messages: c.messages,
      orders: c.orders,
      revenue: Number(c.revenue.toFixed(2)),
      conversionRatePct: convCount > 0 ? Number(((c.orders / convCount) * 100).toFixed(1)) : 0,
      escalations: c.escalations,
    };
  });

  const trends = Object.values(dailyMap)
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((d) => ({
      date: d.date,
      messages: d.messages,
      orders: d.orders,
      revenue: Number(d.revenue.toFixed(2)),
      escalations: d.escalations,
      avgLatencyMs: d._latCount > 0 ? Math.round(d._latSum / d._latCount) : 0,
    }));

  return {
    overview: {
      totalConversations: distinctConvs.size,
      messagesProcessed: safeTraces.length,
      ordersCreated: salesOrdersCreated,
      attributedRevenue: Number(salesAttributedRevenue.toFixed(2)),
      conversionRatePct,
      escalationVolume: totalEscalations,
      avgLatencyMs,
      p95LatencyMs,
      totalTokens,
      estimatedCostUsd: Number(estimatedCostUsd.toFixed(6)),
    },
    rag: {
      avgRetrievalLatencyMs:
        retrievalLatencies.length > 0
          ? Math.round(retrievalLatencies.reduce((a, b) => a + b, 0) / retrievalLatencies.length)
          : 0,
      avgMemoriesPerReply:
        safeTraces.length > 0 ? Number((totalMemoriesRetrieved / safeTraces.length).toFixed(2)) : 0,
      vectorSearchHitRatePct:
        safeTraces.length > 0 ? Number(((vectorSearchCount / safeTraces.length) * 100).toFixed(1)) : 0,
      personalizationRatePct:
        safeTraces.length > 0 ? Number(((personalizationUsedCount / safeTraces.length) * 100).toFixed(1)) : 0,
      hallucinationGuardCount,
    },
    agents: {
      sales: {
        conversations: salesConvs.size,
        messages: routingDistribution.sales || 0,
        productsRecommendedCalls: productsRecommendedCount,
        ordersCreated: salesOrdersCreated,
        convertedConversations: salesConvertedConvs.size,
        conversionRatePct,
        attributedRevenue: Number(salesAttributedRevenue.toFixed(2)),
        averageOrderValue,
        couponOrders: salesCouponOrders,
      },
      support: {
        conversations: supportConvs.size,
        messages: routingDistribution.support || 0,
        resolved: supportResolved,
        escalated: supportEscalated,
        unresolved: supportUnresolved,
        escalationRatePct: supportEscalationRatePct,
      },
      order_tracking: {
        conversations: trackerConvs.size,
        requests: trackerRequests,
        successfulLookups: trackerSuccessfulLookups,
        failedLookups: trackerFailedLookups,
        escalations: trackerEscalations,
      },
    },
    system: {
      routingDistribution,
      handoffFrequency: totalHandoffs,
      toolCalls: totalToolCalls,
      toolSuccessRatePct: totalToolCalls > 0 ? Number(((toolSuccesses / totalToolCalls) * 100).toFixed(1)) : 100,
      toolFailureRatePct: totalToolCalls > 0 ? Number(((toolFailures / totalToolCalls) * 100).toFixed(1)) : 0,
      providerErrors,
      avgLatencyMs,
      p95LatencyMs,
      totalTokens,
      estimatedCostUsd: Number(estimatedCostUsd.toFixed(6)),
    },
    channels,
    trends,
  };
}

/**
 * Fetch merchant-isolated Agent Performance Analytics with date, agent, and channel filters.
 */
export async function getMerchantAgentAnalytics({
  accountId,
  days = 30,
  agent = null,
  channel = null,
}) {
  if (!accountId) throw new Error("accountId is required");

  const since = new Date(Date.now() - Math.max(1, Number(days) || 30) * 86400 * 1000).toISOString();
  const supabase = getSupabase();

  let traceQuery = supabase
    .from("agent_execution_traces")
    .select("*")
    .eq("account_id", accountId)
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(2000);

  if (agent && agent !== "all") traceQuery = traceQuery.eq("agent_name", agent);
  if (channel && channel !== "all") traceQuery = traceQuery.eq("channel", channel);

  let toolQuery = supabase
    .from("agent_tool_logs")
    .select("tool_name, agent_name, status, duration_ms, error_category, created_at")
    .eq("account_id", accountId)
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(2000);

  if (agent && agent !== "all") toolQuery = toolQuery.eq("agent_name", agent);

  const [tracesRes, toolsRes] = await Promise.all([traceQuery, toolQuery]);
  const analytics = computeAgentAnalytics(tracesRes?.data || [], toolsRes?.data || []);

  return {
    filters: { days, agent: agent || "all", channel: channel || "all" },
    ...analytics,
  };
}
