/**
 * POST /api/jobs/webhook-retry
 * QStash-verified worker that replays a failed/dead-letter inbound webhook event
 * through its atomic claim lease and channel processor.
 */

import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { verifyQStashSignature } from "@/lib/queue/qstash";
import { claimWebhookEvent, completeWebhookEvent, failWebhookEvent } from "@/lib/webhooks/event-claim";
import { processIncomingMessage } from "@/lib/channels/processor";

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

export async function POST(req) {
  const rawBody = await req.text();
  const signature = req.headers.get("upstash-signature");

  if (!verifyQStashSignature({ signature, rawBody })) {
    return NextResponse.json({ error: "Invalid QStash signature" }, { status: 401 });
  }

  let body;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const { eventId } = body;
  if (!eventId) {
    return NextResponse.json({ error: "eventId is required" }, { status: 400 });
  }

  const db = admin();
  const { data: ev } = await db
    .from("webhook_events")
    .select("id, provider, external_event_id, account_id, payload")
    .eq("id", eventId)
    .maybeSingle();

  if (!ev) {
    return NextResponse.json({ error: "Event not found" }, { status: 404 });
  }

  const lease = await claimWebhookEvent({
    provider: ev.provider,
    externalEventId: ev.external_event_id,
    accountId: ev.account_id,
    payload: ev.payload,
  });

  if (!lease.claimed) {
    return NextResponse.json({ skipped: true, reason: lease.reason });
  }

  try {
    const p = ev.payload || {};
    if (p.channel && p.senderId) {
      await processIncomingMessage(p);
    }
    await completeWebhookEvent(lease.eventId);
    return NextResponse.json({ success: true, eventId: lease.eventId });
  } catch (err) {
    const result = await failWebhookEvent(lease.eventId, err.message, {
      attempts: lease.attempts,
      maxAttempts: lease.maxAttempts,
    });
    const status = result.status === "dead_letter" ? 200 : 500;
    return NextResponse.json({ error: err.message, dlqStatus: result.status }, { status });
  }
}
