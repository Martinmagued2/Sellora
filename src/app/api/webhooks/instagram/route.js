import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { parseInstagramWebhook, getUserProfile } from "@/lib/channels/meta";
import { parseInstagramCommentWebhook } from "@/lib/channels/meta-comments";
import { processIncomingComment } from "@/lib/channels/comment-processor";
import { processIncomingMessage } from "@/lib/channels/processor";
import { createClient } from "@supabase/supabase-js";
import { verifyMetaSignature } from "@/lib/channels/verify";
import { logSecurityEvent } from "@/lib/security-logger";
import { decryptToken } from "@/lib/token-encryption";
import { claimWebhookEvent, completeWebhookEvent, failWebhookEvent } from "@/lib/webhooks/event-claim";
import { findAccountsByInstagramId } from "@/lib/instagram/unified-login";
import crypto from 'crypto';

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
 * GET — Instagram webhook verification
 * Meta sends a GET to verify the webhook URL during setup
 *
 * Accepts EITHER META_WEBHOOK_VERIFY_TOKEN or WHATSAPP_WEBHOOK_VERIFY_TOKEN
 * (some users configure the same token for both IG/FB and WhatsApp).
 */
export async function GET(request) {
  const { searchParams } = new URL(request.url);

  const mode = searchParams.get("hub.mode");
  const token = searchParams.get("hub.verify_token");
  const challenge = searchParams.get("hub.challenge");

  console.log("[IG-WEBHOOK] Verification request:", { mode, hasToken: !!token });

  if (mode === "subscribe" && token) {
    const expectedTokens = [
      process.env.META_WEBHOOK_VERIFY_TOKEN,
      process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN,
    ].filter(Boolean);

    if (expectedTokens.length === 0) {
      console.error("[IG-WEBHOOK] No verify token configured. Set META_WEBHOOK_VERIFY_TOKEN in Vercel env vars.");
      return NextResponse.json({ error: "Webhook verify token not configured on server" }, { status: 500 });
    }

    for (const expectedToken of expectedTokens) {
      if (token === expectedToken) {
        console.log("[IG-WEBHOOK] ✅ Webhook verified successfully");
        return new Response(challenge, { status: 200 });
      }
      if (token.length === expectedToken.length) {
        try {
          if (crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expectedToken))) {
            console.log("[IG-WEBHOOK] ✅ Webhook verified successfully");
            return new Response(challenge, { status: 200 });
          }
        } catch (e) {}
      }
    }

    console.warn("[IG-WEBHOOK] ❌ Verification failed — token mismatch");
    console.warn("[IG-WEBHOOK] Received:", token.substring(0, 4) + "..." + token.slice(-4));
  }

  return NextResponse.json({ error: "Forbidden" }, { status: 403 });
}

/**
 * POST — Handle incoming Instagram DM messages
 * 
 * Flow: Customer sends IG DM → Meta delivers here → we store + AI replies → 
 * reply shows up in customer's IG DM inbox
 */
export async function POST(request) {
  const rawBody = await request.text();
  const headersList = await headers();
  const signature = headersList.get("x-hub-signature-256");
  const ip = request.headers.get("x-forwarded-for") || "unknown";

  // Verify the webhook signature securely
  if (!verifyMetaSignature(rawBody, signature, process.env.META_APP_SECRET)) {
    console.error("[IG-WEBHOOK] Invalid Instagram webhook signature");
    await logSecurityEvent({
      eventType: "invalid_hmac",
      ipAddress: ip,
      route: "/api/webhooks/instagram",
      details: { channel: "instagram" }
    });
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  const body = JSON.parse(rawBody);

  // Verify this is an Instagram event
  if (body.object !== "instagram") {
    return NextResponse.json({ status: "not_instagram" });
  }

  const parsed = parseInstagramWebhook(body);
  const parsedComments = parseInstagramCommentWebhook(body);

  if ((!parsed || parsed.length === 0) && parsedComments.length === 0) {
    // Could be a read receipt, delivery receipt, etc. — acknowledge it
    return NextResponse.json({ status: "ok" });
  }

  // Process ALL parsed DM/postback events (existing working Instagram DM flow — preserved untouched)
  for (const event of parsed || []) {
    // Acknowledge read receipts (`messaging_seen`) without creating a chat message
    if (event.type === "read") {
      continue;
    }

    if (event.type !== "message" && event.type !== "postback") {
      continue;
    }

    if (!event.pageId || !event.senderId) {
      continue;
    }

    try {
      // Look up the account strictly by canonical `instagram_account_id` first,
      // then legacy `instagram_page_id`, and only fall back to `facebook_page_id`
      // for legacy unmigrated connections.
      let accounts = await findAccountsByInstagramId(getSupabase(), event.pageId);

      if (!accounts || accounts.length === 0) {
        const legacyRes = await getSupabase()
          .from("accounts")
          .select("id, instagram_page_id, instagram_access_token, facebook_access_token")
          .eq("facebook_page_id", event.pageId);
        accounts = legacyRes.data || [];
      }

      if (!accounts || accounts.length === 0) {
        console.error("[IG-WEBHOOK] No account found for IG ID:", event.pageId);
        continue;
      }

      if (accounts.length > 1) {
        console.warn(`[IG-WEBHOOK] Multiple accounts (${accounts.length}) share IG ID: ${event.pageId}. Picking the one with an Instagram access token.`);
      }

      // Prefer the account with an Instagram access token (strictly isolated from Messenger)
      const account =
        accounts.find((a) => a.instagram_access_token) ||
        accounts.find((a) => a.facebook_access_token) ||
        accounts[0];
      const rawToken = account?.instagram_access_token || account?.facebook_access_token;

      // Decrypt the token (no-op if plaintext — backward compatible)
      const igAccessToken = rawToken ? decryptToken(rawToken) : null;

      if (!igAccessToken) {
        console.warn("[IG-WEBHOOK] No Instagram token found for IG account:", event.pageId);
      }

      // Try to get the sender's profile (name, username, pic) — only if we have a token
      let profile = null;
      if (igAccessToken) {
        try {
          profile = await getUserProfile({
            userId: event.senderId,
            accessToken: igAccessToken,
            channel: "instagram",
          });
        } catch (profileErr) {
          console.warn("[IG-WEBHOOK] Could not fetch profile:", profileErr.message);
        }
      }

      // Extract media URLs from attachments (image, video, audio, share, reel)
      const mediaUrls = (event.attachments || [])
        .filter((a) => ["image", "video", "audio", "ig_reel", "share"].includes(a.type))
        .map((a) => a.payload?.url)
        .filter(Boolean);

      const messageText =
        event.type === "postback"
          ? event.title || event.payload || null
          : event.text;

      const processorPayload = {
        senderId: event.senderId,
        senderName: profile?.name || (profile?.username ? `@${profile.username}` : null),
        senderProfilePic: profile?.profile_pic || null,
        text: messageText,
        mediaUrls,
        channel: "instagram",
        pageId: event.pageId,
        platformMessageId: event.messageId,
        accessToken: igAccessToken,
        accountId: account.id,
      };

      // Deterministic event ID guarantees duplicate webhook deliveries are idempotently ignored
      const externalEventId =
        event.messageId ||
        `ig:${event.type}:${event.pageId}:${event.senderId}:${event.timestamp || "0"}`;

      const lease = await claimWebhookEvent({
        provider: "instagram",
        externalEventId,
        accountId: account.id,
        payload: { ...processorPayload, accessToken: undefined },
      });

      if (!lease.claimed) {
        continue;
      }

      try {
        await processIncomingMessage(processorPayload);
        await completeWebhookEvent(lease.eventId);
        console.log(`[IG-WEBHOOK] Processed ${event.type} from ${event.senderId}`);
      } catch (procErr) {
        await failWebhookEvent(lease.eventId, procErr.message, {
          attempts: lease.attempts,
          maxAttempts: lease.maxAttempts,
        });
        throw procErr;
      }

    } catch (err) {
      console.error("[IG-WEBHOOK] Error processing Instagram event:", err.message);
    }
  }

  // Process Instagram `comments` webhook events (after HMAC signature validation)
  for (const commentEvent of parsedComments) {
    try {
      const accounts = await findAccountsByInstagramId(getSupabase(), commentEvent.connectedAccountId);
      if (!accounts || accounts.length === 0) {
        console.warn("[IG-WEBHOOK] No account found for IG comment account ID:", commentEvent.connectedAccountId);
        continue;
      }

      const account = accounts.find((a) => a.instagram_access_token) || accounts[0];
      const igAccessToken = account?.instagram_access_token
        ? decryptToken(account.instagram_access_token)
        : null;

      // Also fetch instagram_handle for business-authored own-reply verification
      const { data: handleRow } = await getSupabase()
        .from("accounts")
        .select("instagram_handle")
        .eq("id", account.id)
        .maybeSingle();

      const lease = await claimWebhookEvent({
        provider: "instagram_comment",
        externalEventId: commentEvent.externalEventId,
        accountId: account.id,
        payload: {
          channel: "instagram",
          commentId: commentEvent.commentId,
          mediaId: commentEvent.mediaId,
          verb: commentEvent.verb,
          entryTime: commentEvent.entryTime,
        },
      });

      if (!lease.claimed) {
        continue;
      }

      try {
        await processIncomingComment({
          accountId: account.id,
          account: { ...account, instagram_handle: handleRow?.instagram_handle || null },
          event: commentEvent,
          accessToken: igAccessToken,
        });
        await completeWebhookEvent(lease.eventId);
      } catch (procErr) {
        await failWebhookEvent(lease.eventId, procErr.message, {
          attempts: lease.attempts,
          maxAttempts: lease.maxAttempts,
        });
        console.error("[IG-WEBHOOK] Error processing Instagram comment:", procErr.message);
      }
    } catch (err) {
      console.error("[IG-WEBHOOK] Comment outer error:", err.message);
    }
  }

  // Always return 200 to prevent Meta from retrying
  return NextResponse.json({ status: "ok" });
}
