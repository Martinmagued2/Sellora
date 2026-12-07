/**
 * Sellora Automation Studio — Server-Side Flow Execution Engine
 *
 * Evaluates active `automation_flows` for a workspace against live events:
 *   Triggers: keyword | new_conversation | order_created | order_status_changed
 *   Conditions: channel | keyword_contains | min_order_total | customer_tag
 *   Actions: send_message | add_tag | assign_conversation | send_notification |
 *            update_customer_status | update_order | trigger_ai_task
 *
 * Designed for reliability: never throws uncaught errors into the messaging pipeline,
 * logs every execution step, and supports pure dry-run simulation for the Flow Builder sandbox.
 */

import { createClient } from "@supabase/supabase-js";
import { notify } from "@/lib/notifications";

let _admin = null;
function getAdmin() {
  if (!_admin) {
    _admin = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.SUPABASE_SERVICE_ROLE_KEY
    );
  }
  return _admin;
}

/**
 * Evaluate whether a single flow matches the incoming event trigger & conditions.
 */
export function matchesFlowTrigger(flow, event) {
  if (!flow) return false;
  const triggerType = flow.trigger_type || "keyword";
  if (triggerType !== event.triggerType) return false;

  const cfg = flow.trigger_config || {};

  // Channel filter (optional)
  if (cfg.channel && cfg.channel !== "all" && event.channel && cfg.channel !== event.channel) {
    return false;
  }

  // Keyword trigger matching
  if (triggerType === "keyword") {
    const keywords = Array.isArray(cfg.keywords)
      ? cfg.keywords
      : typeof cfg.keyword === "string"
        ? cfg.keyword.split(",").map((k) => k.trim()).filter(Boolean)
        : [];
    if (keywords.length === 0) return false;
    const text = (event.text || "").toLowerCase();
    return keywords.some((kw) => text.includes(kw.toLowerCase()));
  }

  // Order status trigger matching
  if (triggerType === "order_status_changed" && cfg.target_status) {
    return event.orderStatus === cfg.target_status;
  }

  return true;
}

/**
 * Evaluate a condition node against the event context.
 */
export function evaluateCondition(nodeData = {}, event = {}) {
  const { field, operator = "contains", value } = nodeData;
  if (!field || value === undefined || value === "") return true;

  let actual = "";
  if (field === "channel") actual = event.channel || "";
  else if (field === "message") actual = event.text || "";
  else if (field === "order_total") actual = Number(event.orderTotal || 0);
  else if (field === "customer_tag") actual = Array.isArray(event.customerTags) ? event.customerTags.join(",") : "";

  if (operator === "equals") return String(actual).toLowerCase() === String(value).toLowerCase();
  if (operator === "contains") return String(actual).toLowerCase().includes(String(value).toLowerCase());
  if (operator === "gte") return Number(actual) >= Number(value);
  if (operator === "lte") return Number(actual) <= Number(value);
  return true;
}

/**
 * Extract ordered executable steps from a flow's stored `steps` array or ReactFlow graph.
 */
export function extractExecutableSteps(flow) {
  const rawSteps = flow?.steps;
  if (Array.isArray(rawSteps)) {
    return rawSteps;
  }
  if (rawSteps && Array.isArray(rawSteps.nodes)) {
    // Topological walk from trigger nodes along edges
    const nodesById = new Map(rawSteps.nodes.map((n) => [n.id, n]));
    const edges = Array.isArray(rawSteps.edges) ? rawSteps.edges : [];
    const adj = new Map();
    for (const e of edges) {
      if (!adj.has(e.source)) adj.set(e.source, []);
      adj.get(e.source).push(e.target);
    }
    const startNodes = rawSteps.nodes.filter((n) => n.type === "trigger");
    const visited = new Set();
    const ordered = [];
    const queue = [...startNodes];
    while (queue.length > 0) {
      const curr = queue.shift();
      if (!curr || visited.has(curr.id)) continue;
      visited.add(curr.id);
      if (curr.type !== "trigger") {
        ordered.push({
          id: curr.id,
          actionType: curr.data?.actionType || "message",
          label: curr.data?.label || "Action",
          config: curr.data || {},
        });
      }
      const nextIds = adj.get(curr.id) || [];
      for (const nid of nextIds) {
        const nextNode = nodesById.get(nid);
        if (nextNode && !visited.has(nid)) queue.push(nextNode);
      }
    }
    return ordered;
  }
  return [];
}

/**
 * Pure dry-run simulation for the Flow Builder Sandbox.
 */
export function simulateFlowExecution(flow, sampleEvent) {
  const trace = [];
  const matched = matchesFlowTrigger(flow, sampleEvent);
  trace.push({
    step: "Trigger Evaluation",
    status: matched ? "matched" : "skipped",
    detail: matched
      ? `Trigger "${flow.trigger_type}" matched incoming event.`
      : `Trigger "${flow.trigger_type}" did not match sample input.`,
  });
  if (!matched) return { matched: false, trace };

  const steps = extractExecutableSteps(flow);
  for (const step of steps) {
    const type = step.actionType || step.type;
    if (type === "condition") {
      const passed = evaluateCondition(step.config, sampleEvent);
      trace.push({
        step: step.label || "Condition",
        status: passed ? "passed" : "halted",
        detail: passed ? "Condition evaluated to true." : "Condition evaluated to false — flow stopped.",
      });
      if (!passed) break;
    } else {
      trace.push({
        step: step.label || type,
        status: "simulated",
        detail: `Would execute "${type}" with config: ${JSON.stringify(step.config?.message || step.config?.tag || step.config?.assigneeId || step.config?.description || "default")}`,
      });
    }
  }
  return { matched: true, trace };
}

/**
 * Execute all matching active flows for an account on a live event.
 */
export async function executeMatchingFlows(accountId, event, helpers = {}) {
  const results = [];
  if (!accountId || !event?.triggerType) return results;

  try {
    const db = getAdmin();
    const { data: flows, error } = await db
      .from("automation_flows")
      .select("*")
      .eq("account_id", accountId)
      .eq("is_active", true);

    if (error || !flows || flows.length === 0) return results;

    for (const flow of flows) {
      if (!matchesFlowTrigger(flow, event)) continue;

      const steps = extractExecutableSteps(flow);
      const stepLogs = [];
      let halted = false;

      for (const step of steps) {
        const actionType = step.actionType || step.type;
        const cfg = step.config || {};
        try {
          if (actionType === "condition") {
            const passed = evaluateCondition(cfg, event);
            stepLogs.push({ step: step.label, status: passed ? "passed" : "halted" });
            if (!passed) {
              halted = true;
              break;
            }
          } else if (actionType === "message" && cfg.message) {
            if (typeof helpers.sendReply === "function") {
              await helpers.sendReply(cfg.message);
            }
            stepLogs.push({ step: "send_message", status: "ok" });
          } else if (actionType === "add_tag" && cfg.tag && event.customerId) {
            const { data: cust } = await db
              .from("customers")
              .select("tags")
              .eq("id", event.customerId)
              .eq("account_id", accountId)
              .maybeSingle();
            const tags = Array.isArray(cust?.tags) ? cust.tags : [];
            if (!tags.includes(cfg.tag)) {
              await db
                .from("customers")
                .update({ tags: [...tags, cfg.tag] })
                .eq("id", event.customerId)
                .eq("account_id", accountId);
            }
            stepLogs.push({ step: "add_tag", tag: cfg.tag, status: "ok" });
          } else if (actionType === "assign_conversation" && cfg.assigneeId && event.conversationId) {
            await db
              .from("conversations")
              .update({ assigned_to: cfg.assigneeId, ai_paused: true })
              .eq("id", event.conversationId)
              .eq("account_id", accountId);
            stepLogs.push({ step: "assign_conversation", status: "ok" });
          } else if (actionType === "send_notification") {
            await notify(accountId, {
              category: "automation",
              type: "flow_triggered",
              title: cfg.title || `Flow "${flow.name}" triggered`,
              message: cfg.message || `Triggered on ${event.channel || "workspace"} event`,
              priority: cfg.priority || "normal",
              actionUrl: event.conversationId ? `/dashboard/conversations?id=${event.conversationId}` : "/dashboard/flows",
            });
            stepLogs.push({ step: "send_notification", status: "ok" });
          } else if (actionType === "update_customer_status" && cfg.status && event.customerId) {
            await db
              .from("customers")
              .update({ status: cfg.status })
              .eq("id", event.customerId)
              .eq("account_id", accountId);
            stepLogs.push({ step: "update_customer_status", status: "ok" });
          } else if (actionType === "update_order" && cfg.status && event.orderId) {
            await db
              .from("orders")
              .update({ status: cfg.status })
              .eq("id", event.orderId)
              .eq("account_id", accountId);
            stepLogs.push({ step: "update_order", status: "ok" });
          }
        } catch (stepErr) {
          stepLogs.push({ step: actionType, status: "error", error: stepErr.message });
        }
      }

      // Increment run counter best-effort
      await db
        .from("automation_flows")
        .update({
          run_count: (flow.run_count || 0) + 1,
          last_run_at: new Date().toISOString(),
        })
        .eq("id", flow.id)
        .eq("account_id", accountId)
        .catch(() => {});

      results.push({ flowId: flow.id, flowName: flow.name, halted, steps: stepLogs });
    }
  } catch (err) {
    console.warn("[FLOW-ENGINE] Execution error (non-fatal):", err.message);
  }

  return results;
}
