/**
 * W10 Core — Integration Recovery Center API
 *
 * GET  /api/integrations/recover — list failed & dead_letter webhook_events + job_runs for workspace
 * POST /api/integrations/recover — replay or dismiss a failed/dead_letter webhook event (owner/admin only)
 */

import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getAuthUser } from "@/lib/auth-helper";
import { resolveEffectiveAccount } from "@/lib/team-auth";
import { resetWebhookEventForReplay } from "@/lib/webhooks/event-claim";
import { publishJob, isQStashConfigured } from "@/lib/queue/qstash";
import { logSecurityEvent } from "@/lib/security-logger";

let _admin = null;
function admin() {
  if (!_admin) {
    _admin = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.SUPABASE_SERVICE_ROLE_KEY
    );
  }
  return _admin;
}

export async function GET(req) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { effectiveAccountId, role } = await resolveEffectiveAccount(user);
    const acctId = effectiveAccountId || user.id;

    if (role !== "owner" && role !== "admin") {
      return NextResponse.json({ error: "Forbidden — owner or admin role required" }, { status: 403 });
    }

    const db = admin();
    const [eventsRes, jobsRes] = await Promise.all([
      db
        .from("webhook_events")
        .select("id, provider, external_event_id, status, attempts, max_attempts, next_retry_at, last_error, created_at")
        .eq("account_id", acctId)
        .in("status", ["failed", "dead_letter"])
        .order("created_at", { ascending: false })
        .limit(50),
      db
        .from("job_runs")
        .select("id, job_type, dedup_id, status, attempts, last_error, created_at, finished_at")
        .eq("account_id", acctId)
        .in("status", ["failed", "dead_letter"])
        .order("created_at", { ascending: false })
        .limit(50),
    ]);

    return NextResponse.json({
      failedEvents: eventsRes.data || [],
      failedJobs: jobsRes.data || [],
      qstashConfigured: isQStashConfigured(),
    });
  } catch (err) {
    console.error("[INTEGRATIONS-RECOVER GET] error:", err.message);
    return NextResponse.json({ error: "Failed to load recovery queue" }, { status: 500 });
  }
}

export async function POST(req) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { effectiveAccountId, role } = await resolveEffectiveAccount(user);
    const acctId = effectiveAccountId || user.id;

    if (role !== "owner" && role !== "admin") {
      return NextResponse.json({ error: "Forbidden — owner or admin role required" }, { status: 403 });
    }

    const body = await req.json().catch(() => null);
    if (!body?.eventId) {
      return NextResponse.json({ error: "eventId is required" }, { status: 400 });
    }

    const action = body.action === "dismiss" ? "dismiss" : "replay";
    const db = admin();

    const ip = req.headers.get("x-forwarded-for") || "unknown";

    if (action === "dismiss") {
      const { data, error } = await db
        .from("webhook_events")
        .update({ status: "completed", last_error: "Dismissed by merchant", processed_at: new Date().toISOString() })
        .eq("id", body.eventId)
        .eq("account_id", acctId)
        .in("status", ["failed", "dead_letter"])
        .select("id, provider, external_event_id")
        .maybeSingle();

      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      if (!data) return NextResponse.json({ error: "Event not found or not recoverable" }, { status: 404 });

      await logSecurityEvent({
        eventType: "dlq_event_dismissed",
        userId: user.id,
        ipAddress: ip,
        route: "/api/integrations/recover",
        details: { accountId: acctId, role, eventId: data.id, provider: data.provider },
      }).catch(() => {});

      return NextResponse.json({ success: true, action: "dismissed", eventId: data.id });
    }

    const reset = await resetWebhookEventForReplay(body.eventId, acctId, db);
    if (!reset) {
      return NextResponse.json({ error: "Event not found or not in failed/dead_letter state" }, { status: 404 });
    }

    const queueResult = await publishJob({
      path: "/api/jobs/webhook-retry",
      body: { eventId: reset.id },
      dedupId: `replay:${reset.id}:${Date.now()}`,
      retries: 3,
    });

    await logSecurityEvent({
      eventType: "dlq_event_replayed",
      userId: user.id,
      ipAddress: ip,
      route: "/api/integrations/recover",
      details: { accountId: acctId, role, eventId: reset.id, provider: reset.provider, queued: queueResult.queued },
    }).catch(() => {});

    return NextResponse.json({
      success: true,
      action: "replayed",
      eventId: reset.id,
      queued: queueResult.queued,
      reason: queueResult.reason || null,
    });
  } catch (err) {
    console.error("[INTEGRATIONS-RECOVER POST] error:", err.message);
    return NextResponse.json({ error: err.message || "Replay failed" }, { status: 500 });
  }
}
