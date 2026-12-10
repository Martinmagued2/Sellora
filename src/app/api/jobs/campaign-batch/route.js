/**
 * POST /api/jobs/campaign-batch
 * QStash-verified worker for chunked campaign delivery (max 25 recipients/batch).
 */

import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { verifyQStashSignature } from "@/lib/queue/qstash";
import { sendMessage } from "@/lib/channels/meta";
import { sendWhatsAppMessage } from "@/lib/whatsapp";
import { decryptToken } from "@/lib/token-encryption";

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

  const { campaignId, accountId, recipients = [], messageTemplate = "" } = body;
  if (!campaignId || !accountId || !Array.isArray(recipients)) {
    return NextResponse.json({ error: "campaignId, accountId, and recipients[] required" }, { status: 400 });
  }

  const db = admin();
  const { data: account } = await db
    .from("accounts")
    .select("whatsapp_access_token, whatsapp_phone_number_id, instagram_access_token, instagram_page_id, facebook_access_token, facebook_page_id")
    .eq("id", accountId)
    .maybeSingle();

  if (!account) {
    return NextResponse.json({ error: "Account not found" }, { status: 404 });
  }

  let sent = 0;
  let failed = 0;

  for (const recipient of recipients.slice(0, 25)) {
    try {
      const text = String(messageTemplate || "").replace(/\{name\}/gi, recipient.name || "there");
      if (recipient.channel === "whatsapp" && account.whatsapp_access_token) {
        await sendWhatsAppMessage({
          to: recipient.phone || recipient.platform_id,
          message: text,
          phoneNumberId: account.whatsapp_phone_number_id,
          accessToken: decryptToken(account.whatsapp_access_token),
        });
        sent++;
      } else if ((recipient.channel === "instagram" || recipient.channel === "facebook") && (account.instagram_access_token || account.facebook_access_token)) {
        const pageId = recipient.channel === "instagram" ? account.instagram_page_id : account.facebook_page_id;
        const rawTok = recipient.channel === "instagram" ? (account.instagram_access_token || account.facebook_access_token) : account.facebook_access_token;
        await sendMessage({
          recipientId: recipient.platform_id,
          message: text,
          pageId,
          accessToken: decryptToken(rawTok),
        });
        sent++;
      } else {
        failed++;
      }
    } catch {
      failed++;
    }
  }

  await db.from("job_runs").insert({
    account_id: accountId,
    job_type: "campaign_batch",
    dedup_id: `${campaignId}:${recipients[0]?.id || "batch"}`,
    status: "completed",
    attempts: 1,
    payload: { campaignId, sent, failed, batchSize: recipients.length },
    finished_at: new Date().toISOString(),
  }).catch(() => {});

  return NextResponse.json({ success: true, sent, failed });
}
