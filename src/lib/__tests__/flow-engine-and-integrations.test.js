import { describe, it, expect, afterEach } from "vitest";
import {
  matchesFlowTrigger,
  evaluateCondition,
  extractExecutableSteps,
  simulateFlowExecution,
} from "@/lib/automation/flow-engine";
import { evaluateIntegrationsHealth } from "@/lib/integrations/registry";
import { getPlanLimits, isLimitExceeded, getAIModelForPlan } from "@/lib/plan-limits";

describe("Automation Flow Engine", () => {
  it("matches keyword trigger case-insensitively with channel filter", () => {
    const flow = {
      trigger_type: "keyword",
      trigger_config: { keywords: ["price", "discount"], channel: "whatsapp" },
    };
    expect(matchesFlowTrigger(flow, { triggerType: "keyword", channel: "whatsapp", text: "What is the PRICE?" })).toBe(true);
    expect(matchesFlowTrigger(flow, { triggerType: "keyword", channel: "instagram", text: "What is the price?" })).toBe(false);
    expect(matchesFlowTrigger(flow, { triggerType: "keyword", channel: "whatsapp", text: "Hello there" })).toBe(false);
  });

  it("evaluates condition operators accurately", () => {
    expect(evaluateCondition({ field: "order_total", operator: "gte", value: 500 }, { orderTotal: 750 })).toBe(true);
    expect(evaluateCondition({ field: "order_total", operator: "gte", value: 500 }, { orderTotal: 250 })).toBe(false);
    expect(evaluateCondition({ field: "channel", operator: "equals", value: "instagram" }, { channel: "instagram" })).toBe(true);
    expect(evaluateCondition({ field: "message", operator: "contains", value: "urgent" }, { text: "This is URGENT!" })).toBe(true);
  });

  it("extracts ordered executable steps from a ReactFlow graph", () => {
    const flow = {
      trigger_type: "keyword",
      trigger_config: { keywords: ["shipping"] },
      steps: {
        nodes: [
          { id: "t1", type: "trigger", data: { label: "Start" } },
          { id: "a1", type: "action", data: { actionType: "add_tag", label: "Tag VIP", tag: "shipping-inquiry" } },
          { id: "a2", type: "action", data: { actionType: "message", label: "Reply", message: "Shipping takes 2-3 days." } },
        ],
        edges: [
          { id: "e1", source: "t1", target: "a1" },
          { id: "e2", source: "a1", target: "a2" },
        ],
      },
    };
    const steps = extractExecutableSteps(flow);
    expect(steps).toHaveLength(2);
    expect(steps[0].actionType).toBe("add_tag");
    expect(steps[1].actionType).toBe("message");
  });

  it("simulates flow execution and halts on failing condition", () => {
    const flow = {
      trigger_type: "keyword",
      trigger_config: { keywords: ["buy"] },
      steps: {
        nodes: [
          { id: "t1", type: "trigger", data: { label: "Trigger" } },
          { id: "c1", type: "action", data: { actionType: "condition", label: "Check Channel", field: "channel", operator: "equals", value: "instagram" } },
          { id: "a1", type: "action", data: { actionType: "message", label: "Send Offer", message: "10% off!" } },
        ],
        edges: [
          { id: "e1", source: "t1", target: "c1" },
          { id: "e2", source: "c1", target: "a1" },
        ],
      },
    };
    const halted = simulateFlowExecution(flow, { triggerType: "keyword", channel: "whatsapp", text: "I want to buy" });
    expect(halted.matched).toBe(true);
    expect(halted.trace.some((t) => t.status === "halted")).toBe(true);
    expect(halted.trace.some((t) => t.step === "Send Offer")).toBe(false);

    const passed = simulateFlowExecution(flow, { triggerType: "keyword", channel: "instagram", text: "I want to buy" });
    expect(passed.matched).toBe(true);
    expect(passed.trace.some((t) => t.step === "Send Offer")).toBe(true);
  });
});

describe("Integration Provider Registry Health Diagnostics", () => {
  const envBackup = { ...process.env };
  afterEach(() => {
    process.env = { ...envBackup };
  });

  it("flags degraded Instagram connection when instagram_page_id is missing", () => {
    process.env.META_APP_ID = "app-id";
    process.env.META_APP_SECRET = "app-secret";
    process.env.META_WEBHOOK_VERIFY_TOKEN = "verify-token";
    const health = evaluateIntegrationsHealth({
      instagram_connected: true,
      instagram_page_id: null,
      instagram_access_token: "plain_test_token_1234567890",
    });
    const ig = health.find((h) => h.id === "instagram");
    expect(ig.status).toBe("degraded");
    expect(ig.diagnostics.join(" ")).toContain("instagram_page_id");
  });

  it("reports awaiting_env for QStash and Resend when env vars are missing, and excludes removed Paymob", () => {
    delete process.env.QSTASH_TOKEN;
    delete process.env.RESEND_API_KEY;
    const health = evaluateIntegrationsHealth({});
    expect(health.find((h) => h.id === "paymob")).toBeUndefined();
    expect(health.find((h) => h.id === "qstash").status).toBe("awaiting_env");
    expect(health.find((h) => h.id === "resend").status).toBe("awaiting_env");
    expect(health.find((h) => h.id === "instapay").status).toBe("disconnected");
  });

  it("marks InstaPay connected when instapay_handle or wallet_number is configured", () => {
    const health = evaluateIntegrationsHealth({ instapay_handle: "store@instapay" });
    expect(health.find((h) => h.id === "instapay").status).toBe("connected");
  });
});

describe("Plan Limits & AI Model Mapping", () => {
  it("enforces caps and treats -1 as unlimited", () => {
    expect(isLimitExceeded(25, getPlanLimits("starter").products)).toBe(true);
    expect(isLimitExceeded(24, getPlanLimits("starter").products)).toBe(false);
    expect(isLimitExceeded(99999, getPlanLimits("business").products)).toBe(false);
  });

  it("maps plans to valid current Groq and Gemini model IDs", () => {
    expect(getAIModelForPlan("starter").model).toBe("llama-3.3-70b-versatile");
    expect(getAIModelForPlan("professional").model).toBe("gemini-2.0-flash");
    expect(getAIModelForPlan("business").model).toBe("gemini-2.5-flash");
  });
});
