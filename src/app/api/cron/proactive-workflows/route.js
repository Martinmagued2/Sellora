import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import {
  isWithinQuietHours,
  checkChannelMessagingEligibility,
  generateProactiveMessage,
} from "@/lib/ai/proactive-workflows";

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

function isAuthorizedCron(request) {
  const secret = process.env.CRON_PROACTIVE_SECRET || process.env.CRON_SECRET;
  if (!secret) return false;
  const auth = request.headers.get("authorization") || "";
  const headerSecret = request.headers.get("x-cron-secret") || "";
  const urlSecret = new URL(request.url).searchParams.get("secret") || "";
  return auth === `Bearer ${secret}` || headerSecret === secret || urlSecret === secret;
}

/**
 * GET/POST /api/cron/proactive-workflows
 *
 * Scheduled runner for merchant-enabled proactive AI workflows:
 *  - `abandoned_purchase`
 *  - `unresolved_support`
 *  - `sales_opportunity`
 *
 * Strictly enforces:
 *  - Merchant opt-in (`is_enabled = true AND is_paused = false`)
 *  - Quiet hours in merchant's timezone
 *  - Explicit marketing consent for promotional messages (NEVER defaults to true)
 *  - Meta 24-hour customer-service window
 *  - Completed-order cancellation + cooldown + idempotency key deduplication
 *  - Queues compliant follow-ups as merchant-visible notifications/suggestions or
 *    records skipped/deferred status honestly in `proactive_workflow_runs`.
 */
async function handleCron(request) {
  if (!isAuthorizedCron(request)) {
    return NextResponse.json({ error: "Unauthorized cron invocation" }, { status: 401 });
  }

  const db = getAdmin();
  const now = new Date();
  const summary = {
    scannedWorkflows: 0,
    evaluatedCandidates: 0,
    queued: 0,
    skippedQuietHours: 0,
    skippedCompliance: 0,
    skippedCompletedOrder: 0,
    skippedDuplicate: 0,
    errors: 0,
  };

  try {
    const { data: workflows, error: wfErr } = await db
      .from("proactive_workflows")
      .select("*")
      .eq("is_enabled", true)
      .eq("is_paused", false)
      .limit(100);

    if (wfErr) {
      return NextResponse.json({ error: wfErr.message }, { status: 500 });
    }

    for (const wf of workflows || []) {
      summary.scannedWorkflows++;

      // 1. Quiet hours gate
      if (isWithinQuietHours(now, wf.quiet_hours_start, wf.quiet_hours_end, wf.timezone || "Africa/Cairo")) {
        summary.skippedQuietHours++;
        continue;
      }

      const inactivityCutoff = new Date(now.getTime() - (wf.inactivity_minutes || 60) * 60000).toISOString();
      const windowCutoff = new Date(now.getTime() - 24 * 60 * 60000).toISOString();

      // 2. Find candidate conversations strictly scoped to wf.account_id
      let convQuery = db
        .from("conversations")
        .select("id, account_id, customer_id, channel, status, last_message_at, escalation_reason")
        .eq("account_id", wf.account_id)
        .lte("last_message_at", inactivityCutoff)
        .gte("last_message_at", windowCutoff)
        .limit(20);

      if (wf.workflow_type === "unresolved_support") {
        convQuery = convQuery.in("status", ["needs_attention", "escalated"]);
      } else {
        convQuery = convQuery.in("status", ["new", "open", "in_progress", "waiting_customer"]);
      }

      const { data: convs } = await convQuery;
      for (const conv of convs || []) {
        summary.evaluatedCandidates++;
        if (!conv.customer_id) continue;

        const cooldownBucket = Math.floor(now.getTime() / ((wf.cooldown_hours || 48) * 3600000));
        const idempotencyKey = `pw:${wf.workflow_type}:${conv.id}:${cooldownBucket}`;

        // 3. Idempotency / cooldown check
        const { data: existingRun } = await db
          .from("proactive_workflow_runs")
          .select("id")
          .eq("account_id", wf.account_id)
          .eq("idempotency_key", idempotencyKey)
          .maybeSingle();

        if (existingRun?.id) {
          summary.skippedDuplicate++;
          continue;
        }

        // 4. Cancel automatically if customer already completed an order since last message
        if (wf.workflow_type !== "unresolved_support") {
          const { data: recentOrder } = await db
            .from("orders")
            .select("id")
            .eq("account_id", wf.account_id)
            .eq("customer_id", conv.customer_id)
            .neq("status", "cancelled")
            .gte("created_at", conv.last_message_at)
            .limit(1)
            .maybeSingle();

          if (recentOrder?.id) {
            summary.skippedCompletedOrder++;
            continue;
          }
        }

        // 5. Fetch customer consent & memory context
        const { data: customer } = await db
          .from("customers")
          .select("id, name, marketing_consent, whatsapp_opt_in")
          .eq("id", conv.customer_id)
          .eq("account_id", wf.account_id)
          .maybeSingle();

        const hasConsent = customer?.marketing_consent === true || customer?.whatsapp_opt_in === true;
        const isPromotional = wf.workflow_type === "sales_opportunity";

        const eligibility = checkChannelMessagingEligibility({
          channel: conv.channel,
          lastIncomingAt: conv.last_message_at,
          hasMarketingConsent: hasConsent,
          requireMarketingConsent: wf.require_marketing_consent !== false,
          isPromotional,
          now,
        });

        if (!eligibility.eligible) {
          summary.skippedCompliance++;
          await db
            .from("proactive_workflow_runs")
            .insert({
              workflow_id: wf.id,
              account_id: wf.account_id,
              customer_id: conv.customer_id,
              conversation_id: conv.id,
              workflow_type: wf.workflow_type,
              channel: conv.channel,
              idempotency_key: idempotencyKey,
              status: eligibility.status || "skipped",
              skip_reason: eligibility.reason,
            })
            .catch(() => {});
          continue;
        }

        // 6. Generate contextual message & queue merchant-approved follow-up suggestion
        const generatedMessage = generateProactiveMessage({
          workflowType: wf.workflow_type,
          customerName: customer?.name || "there",
          template: wf.message_template,
          issueSummary: conv.escalation_reason || null,
        });

        const { error: runErr } = await db.from("proactive_workflow_runs").insert({
          workflow_id: wf.id,
          account_id: wf.account_id,
          customer_id: conv.customer_id,
          conversation_id: conv.id,
          workflow_type: wf.workflow_type,
          channel: conv.channel,
          idempotency_key: idempotencyKey,
          status: "queued",
          message_preview: generatedMessage.slice(0, 300),
        });

        if (runErr) {
          summary.errors++;
          continue;
        }

        // Surface in merchant notifications so the merchant can approve/send with 1 click
        await db
          .from("notifications")
          .insert({
            account_id: wf.account_id,
            type: "proactive_followup",
            title: `Proactive Follow-Up Ready (${wf.name})`,
            message: `${customer?.name || "Customer"}: "${generatedMessage.slice(0, 140)}"`,
            data: {
              conversation_id: conv.id,
              customer_id: conv.customer_id,
              workflow_type: wf.workflow_type,
              suggested_message: generatedMessage,
            },
            read: false,
          })
          .catch(() => {});

        summary.queued++;
      }
    }

    return NextResponse.json({ success: true, ranAt: now.toISOString(), summary });
  } catch (err) {
    console.error("[CRON-PROACTIVE] Error:", err.message);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function GET(request) {
  return handleCron(request);
}

export async function POST(request) {
  return handleCron(request);
}
