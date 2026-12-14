import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  extractCustomerMemoriesFromMessage,
  containsSensitiveMemoryData,
  formatMemoriesForPrompt,
} from "@/lib/ai/customer-memory";
import {
  isWithinQuietHours,
  checkChannelMessagingEligibility,
  evaluateProactiveEligibility,
  generateProactiveMessage,
} from "@/lib/ai/proactive-workflows";
import { computeAgentAnalytics } from "@/lib/ai/analytics";
import {
  redactSensitiveMetadata,
  estimateLlmCostUsd,
  classifyAgentError,
} from "@/lib/ai/observability";

// ─── Supabase & Auth Mocks for DB Execution Path Tests ───
let tableHandlers = {};
const mockGetAuthUser = vi.fn();

function makeChain(table) {
  const state = { table, op: null, payload: null, filters: [] };
  const chain = {
    select: vi.fn((cols) => {
      if (!state.op) state.op = "select";
      state.selectCols = cols;
      return chain;
    }),
    insert: vi.fn((payload) => {
      state.op = "insert";
      state.payload = payload;
      return chain;
    }),
    update: vi.fn((payload) => {
      state.op = "update";
      state.payload = payload;
      return chain;
    }),
    eq: vi.fn((col, val) => {
      state.filters.push(["eq", col, val]);
      return chain;
    }),
    lte: vi.fn((col, val) => {
      state.filters.push(["lte", col, val]);
      return chain;
    }),
    gte: vi.fn((col, val) => {
      state.filters.push(["gte", col, val]);
      return chain;
    }),
    in: vi.fn((col, vals) => {
      state.filters.push(["in", col, vals]);
      return chain;
    }),
    or: vi.fn((expr) => {
      state.filters.push(["or", expr]);
      return chain;
    }),
    order: vi.fn(() => chain),
    limit: vi.fn(() => chain),
    maybeSingle: vi.fn(() => {
      const h = tableHandlers[table];
      return Promise.resolve(h ? h(state) : { data: null, error: null });
    }),
    single: vi.fn(() => {
      const h = tableHandlers[table];
      return Promise.resolve(h ? h(state) : { data: null, error: null });
    }),
    then: (resolve) => {
      const h = tableHandlers[table];
      return Promise.resolve(h ? h(state) : { data: [], error: null }).then(resolve);
    },
  };
  return chain;
}

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({
    from: vi.fn((table) => makeChain(table)),
  })),
}));

vi.mock("@/lib/auth-helper", () => ({
  getAuthUser: (...args) => mockGetAuthUser(...args),
}));

import {
  upsertCustomerMemory,
  deleteCustomerMemory,
  purgeExpiredMemories,
} from "@/lib/ai/customer-memory";
import { executeProactiveWorkflowRun } from "@/lib/ai/proactive-workflows";
import { recordAgentExecutionTrace } from "@/lib/ai/observability";
import { GET as adminObsGET } from "@/app/api/admin/ai-observability/route";

const ACCT_A = "acct-a-uuid";
const CUST_1 = "cust-1-uuid";

describe("1. Persistent Customer Intelligence — Extraction, Conflict Resolution & Security", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tableHandlers = {};
  });

  it("extracts explicit preferences & corrections in EN and AR and blocks sensitive credentials", () => {
    const en = extractCustomerMemoriesFromMessage("Actually I prefer navy now, my size is L, budget under 1200 EGP");
    expect(en.some((m) => m.category === "preference_color" && m.memoryValue === "navy" && m.provenance === "explicit")).toBe(true);
    expect(en.some((m) => m.category === "preference_size" && m.memoryValue === "L")).toBe(true);
    expect(en.some((m) => m.category === "preference_budget" && m.memoryValue === "1200 EGP")).toBe(true);

    const ar = extractCustomerMemoriesFromMessage("بفضل اللون الأسود ومقاسي M وميزانيتي 800 جنيه");
    expect(ar.some((m) => m.category === "preference_color")).toBe(true);
    expect(ar.some((m) => m.category === "preference_size" && m.memoryValue === "M")).toBe(true);

    // Full-word English & Arabic size preferences (e.g. "I prefer size medium")
    const fullWordEn = extractCustomerMemoriesFromMessage("I prefer size medium");
    expect(fullWordEn.some((m) => m.category === "preference_size" && m.memoryValue === "M" && m.provenance === "explicit")).toBe(true);
    const fullWordXl = extractCustomerMemoriesFromMessage("I wear extra large");
    expect(fullWordXl.some((m) => m.category === "preference_size" && m.memoryValue === "XL")).toBe(true);
    const fullWordAr = extractCustomerMemoriesFromMessage("مقاسي ميديم");
    expect(fullWordAr.some((m) => m.category === "preference_size" && m.memoryValue === "M")).toBe(true);

    expect(containsSensitiveMemoryData("My card is 4111 1111 1111 1111")).toBe(true);
    expect(containsSensitiveMemoryData("password: mySecret123")).toBe(true);
    expect(containsSensitiveMemoryData("enc:v1:abc.def.ghi")).toBe(true);
    expect(containsSensitiveMemoryData("prefers black linen shirts")).toBe(false);
  });

  it("preserves explicit memories over conflicting inferences and supersedes on explicit customer correction", async () => {
    let activeMem = {
      id: "mem-1",
      memory_value: "black",
      provenance: "explicit",
      confidence: 0.95,
      status: "active",
    };
    const updates = [];
    const inserts = [];

    tableHandlers.customer_memories = (q) => {
      if (q.op === "select") return { data: activeMem, error: null };
      if (q.op === "update") {
        updates.push(q.payload);
        return { data: { ...activeMem, ...q.payload }, error: null };
      }
      if (q.op === "insert") {
        inserts.push(q.payload);
        return { data: { id: "mem-2", ...q.payload }, error: null };
      }
      return { data: null, error: null };
    };

    // 1. Conflicting AI inference MUST NOT overwrite explicit customer preference
    const inferredConflict = await upsertCustomerMemory({
      accountId: ACCT_A,
      customerId: CUST_1,
      category: "preference_color",
      memoryKey: "preferred_color",
      memoryValue: "red",
      provenance: "inferred",
      confidence: 0.65,
    });
    expect(inferredConflict.success).toBe(true);
    expect(inferredConflict.action).toBe("preserved_higher_provenance");
    expect(inserts).toHaveLength(0);

    // 2. Explicit customer correction supersedes old memory and inserts new one
    const correction = await upsertCustomerMemory({
      accountId: ACCT_A,
      customerId: CUST_1,
      category: "preference_color",
      memoryKey: "preferred_color",
      memoryValue: "navy",
      provenance: "explicit",
      confidence: 0.98,
      source: "customer_correction",
    });
    expect(correction.success).toBe(true);
    expect(correction.action).toBe("superseded_and_created");
    expect(updates[0].status).toBe("superseded");
    expect(inserts[0].memory_value).toBe("navy");

    // 3. Sensitive values rejected before DB write
    const blocked = await upsertCustomerMemory({
      accountId: ACCT_A,
      customerId: CUST_1,
      category: "conversation_fact",
      memoryKey: "card",
      memoryValue: "4111-1111-1111-1111",
      provenance: "explicit",
    });
    expect(blocked.success).toBe(false);
    expect(blocked.blocked).toBe(true);
  });

  it("supports memory deletion, expiration purge, and provenance-labeled prompt formatting", async () => {
    tableHandlers.customer_memories = (q) => {
      if (q.op === "update") return { data: [{ id: "m1" }, { id: "m2" }], error: null };
      return { data: [], error: null };
    };

    const del = await deleteCustomerMemory({ accountId: ACCT_A, memoryId: "mem-1" });
    expect(del.success).toBe(true);

    const purged = await purgeExpiredMemories(ACCT_A);
    expect(purged.success).toBe(true);
    expect(purged.purged).toBe(2);

    const formatted = formatMemoriesForPrompt([
      { category: "preference_color", memory_key: "preferred_color", memory_value: "black", provenance: "inferred", confidence: 0.7 },
    ]);
    expect(formatted).toContain("[inferred]");
    expect(formatted).toMatch(/NEVER state an \[inferred\] preference as something the customer explicitly told you/i);
  });
});

describe("2. Proactive Agent Workflows — Quiet Hours, Consent, 24h Window, Idempotency & Retries", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tableHandlers = {};
  });

  it("enforces quiet hours, completed-order cancellation, marketing consent, 24h window, and workflow pause", () => {
    // 23:00 UTC = 01:00 Cairo (inside 22:00–09:00 quiet hours)
    const lateNight = new Date("2026-06-10T23:00:00Z");
    const midday = new Date("2026-06-10T12:00:00Z"); // 15:00 Cairo (outside quiet hours)

    expect(isWithinQuietHours(lateNight, 22, 9, "Africa/Cairo")).toBe(true);
    expect(isWithinQuietHours(midday, 22, 9, "Africa/Cairo")).toBe(false);

    const baseWf = {
      id: "wf-1",
      workflow_type: "abandoned_purchase",
      is_enabled: true,
      is_paused: false,
      max_attempts: 2,
      quiet_hours_start: 22,
      quiet_hours_end: 9,
      timezone: "Africa/Cairo",
      require_marketing_consent: true,
    };

    const recentCandidate = {
      customerId: CUST_1,
      conversationId: "conv-1",
      channel: "whatsapp",
      lastIncomingAt: new Date(midday.getTime() - 2 * 3600 * 1000).toISOString(),
      hasMarketingConsent: false,
    };

    // Completed order cancels abandoned purchase follow-up
    expect(
      evaluateProactiveEligibility({
        workflow: baseWf,
        candidate: recentCandidate,
        hasCompletedOrderSince: true,
        now: midday,
      }).status
    ).toBe("skipped_completed_order");

    // Quiet hours skips
    expect(
      evaluateProactiveEligibility({
        workflow: baseWf,
        candidate: recentCandidate,
        now: lateNight,
      }).status
    ).toBe("skipped_quiet_hours");

    // Paused workflow cancels
    expect(
      evaluateProactiveEligibility({
        workflow: { ...baseWf, is_paused: true },
        candidate: recentCandidate,
        now: midday,
      }).status
    ).toBe("cancelled");

    // Outside 24h Meta window skips
    expect(
      checkChannelMessagingEligibility({
        channel: "instagram",
        lastIncomingAt: new Date(midday.getTime() - 30 * 3600 * 1000).toISOString(),
        now: midday,
      }).status
    ).toBe("skipped_window");

    // Promotional sales opportunity without verified consent skips
    expect(
      evaluateProactiveEligibility({
        workflow: { ...baseWf, workflow_type: "sales_opportunity" },
        candidate: recentCandidate,
        now: midday,
      }).status
    ).toBe("skipped_consent");
  });

  it("prevents duplicate follow-ups via idempotency and schedules retry on failed delivery", async () => {
    const runs = [];
    tableHandlers.proactive_workflow_runs = (q) => {
      if (q.op === "select") {
        const keyFilter = q.filters.find((f) => f[1] === "idempotency_key");
        const found = runs.find((r) => r.idempotency_key === keyFilter?.[2]);
        return { data: found || null, error: null };
      }
      if (q.op === "insert") {
        const row = { id: `run-${runs.length + 1}`, ...q.payload };
        runs.push(row);
        return { data: { id: row.id }, error: null };
      }
      return { data: null, error: null };
    };

    const midday = new Date("2026-06-10T12:00:00Z");
    const wf = {
      id: "wf-1",
      workflow_type: "abandoned_purchase",
      is_enabled: true,
      is_paused: false,
      max_attempts: 2,
      quiet_hours_start: 22,
      quiet_hours_end: 9,
      timezone: "Africa/Cairo",
    };
    const candidate = {
      customerId: CUST_1,
      conversationId: "conv-1",
      customerName: "Sara",
      productNames: ["Linen Shirt"],
      channel: "instagram",
      recipientId: "ig-123",
      lastIncomingAt: new Date(midday.getTime() - 3600 * 1000).toISOString(),
    };

    // 1. Failed delivery → status: failed + nextRetryAt set (never falsely marked sent)
    const failed = await executeProactiveWorkflowRun({
      accountId: ACCT_A,
      workflow: wf,
      candidate,
      businessName: "Sellora Shop",
      deliverFn: async () => ({ success: false, error: "Meta API timeout" }),
      now: midday,
    });
    expect(failed.success).toBe(false);
    expect(failed.status).toBe("failed");
    expect(failed.nextRetryAt).toBeTruthy();

    // 2. Duplicate run same day → skipped via idempotency key
    const dup = await executeProactiveWorkflowRun({
      accountId: ACCT_A,
      workflow: wf,
      candidate,
      businessName: "Sellora Shop",
      deliverFn: async () => ({ success: true }),
      now: midday,
    });
    expect(dup.duplicate).toBe(true);
    expect(runs).toHaveLength(1);

    // Contextual Arabic message check
    const arMsg = generateProactiveMessage({
      workflowType: "unresolved_support",
      businessName: "Sellora",
      customerName: "أحمد",
      language: "ar",
    });
    expect(arMsg).toContain("أحمد");
    expect(arMsg).toContain("Sellora");
  });
});

describe("3 & 4. Agent Performance Analytics & Observability — Conversions, Redaction, Traces & Admin Auth", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tableHandlers = {};
  });

  it("computes accurate agent-level, channel-level, conversion, and revenue metrics without fabrication", () => {
    const traces = [
      {
        conversation_id: "c1",
        agent_name: "sales",
        channel: "instagram",
        order_created: true,
        order_revenue: 1200,
        coupon_used: true,
        latency_ms: 420,
        total_tokens: 500,
        estimated_cost_usd: 0.001,
        created_at: "2026-06-10T10:00:00Z",
      },
      {
        conversation_id: "c2",
        agent_name: "sales",
        channel: "whatsapp",
        order_created: false,
        order_revenue: 0,
        latency_ms: 380,
        total_tokens: 400,
        estimated_cost_usd: 0.001,
        created_at: "2026-06-10T11:00:00Z",
      },
      {
        conversation_id: "c3",
        agent_name: "support",
        channel: "whatsapp",
        handoff_from: "order_tracking",
        handoff_to: "support",
        escalated: true,
        resolution_status: "escalated",
        latency_ms: 600,
        created_at: "2026-06-10T12:00:00Z",
      },
      {
        conversation_id: "c4",
        agent_name: "order_tracking",
        channel: "facebook",
        escalated: false,
        latency_ms: 210,
        created_at: "2026-06-10T13:00:00Z",
      },
    ];
    const toolLogs = [
      { tool_name: "recommend_products", status: "success" },
      { tool_name: "create_order", status: "success" },
      { tool_name: "get_order_status", status: "success" },
      { tool_name: "get_order_status", status: "error" },
    ];

    const stats = computeAgentAnalytics(traces, toolLogs);
    expect(stats.overview.totalConversations).toBe(4);
    expect(stats.overview.ordersCreated).toBe(1);
    expect(stats.overview.attributedRevenue).toBe(1200);
    expect(stats.agents.sales.conversionRatePct).toBe(50);
    expect(stats.agents.sales.averageOrderValue).toBe(1200);
    expect(stats.agents.sales.couponOrders).toBe(1);
    expect(stats.agents.support.escalated).toBe(1);
    expect(stats.agents.order_tracking.successfulLookups).toBe(1);
    expect(stats.agents.order_tracking.failedLookups).toBe(1);
    expect(stats.system.handoffFrequency).toBe(1);
    expect(stats.system.toolSuccessRatePct).toBe(75);
    expect(stats.channels).toHaveLength(3);
  });

  it("redacts sensitive credentials from tool metadata, deduplicates traces, and classifies errors", async () => {
    const redacted = redactSensitiveMetadata({
      access_token: "EAASECRET12345678901234567890",
      password: "secret",
      nested: { note: "Card 4111-1111-1111-1111 and enc:v1:a.b.c" },
      safeField: "Black / M",
    });
    expect(redacted.access_token).toBe("[REDACTED]");
    expect(redacted.password).toBe("[REDACTED]");
    expect(redacted.nested.note).not.toContain("4111");
    expect(redacted.nested.note).not.toContain("enc:v1:");
    expect(redacted.safeField).toBe("Black / M");

    expect(estimateLlmCostUsd({ provider: "openrouter/free", promptTokens: 1000, completionTokens: 500 })).toBe(0);
    expect(classifyAgentError("Request timed out after 25s").category).toBe("timeout");
    expect(classifyAgentError("Supabase PGRST204 error").severity).toBe("critical");

    // Trace deduplication
    const savedTraces = [];
    const savedToolLogs = [];
    tableHandlers.agent_execution_traces = (q) => {
      if (q.op === "select") {
        const keyFilter = q.filters.find((f) => f[1] === "idempotency_key");
        const found = savedTraces.find((t) => t.idempotency_key === keyFilter?.[2]);
        return { data: found || null, error: null };
      }
      if (q.op === "insert") {
        const row = { id: "trace-1", ...q.payload };
        savedTraces.push(row);
        return { data: { id: row.id }, error: null };
      }
      return { data: null, error: null };
    };
    tableHandlers.agent_tool_logs = (q) => {
      if (q.op === "insert") savedToolLogs.push(...q.payload);
      return { data: null, error: null };
    };

    const first = await recordAgentExecutionTrace({
      accountId: ACCT_A,
      conversationId: "c1",
      idempotencyKey: "trace:mid-1",
      agentName: "sales",
      toolLogs: [{ toolName: "create_order", status: "success", args: { accessToken: "secret" } }],
    });
    expect(first.success).toBe(true);
    expect(first.duplicate).toBe(false);
    expect(savedToolLogs).toHaveLength(1);
    expect(savedToolLogs[0].input_metadata.accessToken).toBe("[REDACTED]");

    const dup = await recordAgentExecutionTrace({
      accountId: ACCT_A,
      conversationId: "c1",
      idempotencyKey: "trace:mid-1",
      agentName: "sales",
    });
    expect(dup.duplicate).toBe(true);
    expect(savedTraces).toHaveLength(1);
  });

  it("enforces strict administrator authorization on /api/admin/ai-observability", async () => {
    // 1. Unauthenticated → 401
    mockGetAuthUser.mockResolvedValueOnce(null);
    const res401 = await adminObsGET(new Request("https://www.sellorachat.com/api/admin/ai-observability"));
    expect(res401.status).toBe(401);

    // 2. Authenticated non-admin merchant → 403
    mockGetAuthUser.mockResolvedValueOnce({ id: "merchant-1" });
    tableHandlers.accounts = () => ({ data: { role: "merchant" }, error: null });
    const res403 = await adminObsGET(new Request("https://www.sellorachat.com/api/admin/ai-observability"));
    expect(res403.status).toBe(403);

    // 3. Authenticated admin → 200
    mockGetAuthUser.mockResolvedValueOnce({ id: "admin-1" });
    tableHandlers.accounts = () => ({ data: { role: "admin" }, error: null });
    tableHandlers.agent_execution_traces = () => ({ data: [], error: null });
    tableHandlers.agent_tool_logs = () => ({ data: [], error: null });
    tableHandlers.audit_logs = () => ({ data: null, error: null });
    const res200 = await adminObsGET(new Request("https://www.sellorachat.com/api/admin/ai-observability?days=7"));
    expect(res200.status).toBe(200);
    const json = await res200.json();
    expect(json.success).toBe(true);
    expect(json.periodDays).toBe(7);
  });
});
