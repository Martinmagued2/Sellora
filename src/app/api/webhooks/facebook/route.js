import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { parseFacebookWebhook, getUserProfile } from "@/lib/channels/meta";
import { parseFacebookCommentWebhook } from "@/lib/channels/meta-comments";
import { processIncomingComment } from "@/lib/channels/comment-processor";
import { processIncomingMessage } from "@/lib/channels/processor";
import { createClient } from "@supabase/supabase-js";
import { verifyMetaSignature } from "@/lib/channels/verify";
import { logSecurityEvent } from "@/lib/security-logger";
import { decryptToken } from "@/lib/token-encryption";
import { claimWebhookEvent, completeWebhookEvent, failWebhookEvent } from "@/lib/webhooks/event-claim";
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
 * GET — Facebook Messenger webhook verification
 *
 * Accepts EITHER META_WEBHOOK_VERIFY_TOKEN or WHATSAPP_WEBHOOK_VERIFY_TOKEN.
 */
export async function GET(request) {
  const { searchParams } = new URL(request.url);

  const mode = searchParams.get("hub.mode");
  const token = searchParams.get("hub.verify_token");
  const challenge = searchParams.get("hub.challenge");

  console.log("[FB-WEBHOOK] Verification request:", { mode, hasToken: !!token, hasChallenge: !!challenge });

  if (mode === "subscribe" && token) {
    const expectedTokens = [
      process.env.META_WEBHOOK_VERIFY_TOKEN,
      process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN,
    ].filter(Boolean);

    if (expectedTokens.length === 0) {
      console.error("[FB-WEBHOOK] No verify token configured. Set META_WEBHOOK_VERIFY_TOKEN in Vercel env vars.");
      return NextResponse.json({ error: "Webhook verify token not configured on server" }, { status: 500 });
    }

    console.log("[FB-WEBHOOK] Configured tokens:", expectedTokens.length, "token(s)");
    console.log("[FB-WEBHOOK] Received token length:", token.length);
    expectedTokens.forEach((t, i) => console.log(`[FB-WEBHOOK] Expected token ${i+1} length:`, t.length));

    for (const expectedToken of expectedTokens) {
      // Use plain string comparison first (more reliable than timingSafeEqual
      // which throws on length mismatch)
      if (token === expectedToken) {
        console.log("[FB-WEBHOOK] ✅ Webhook verified successfully (exact match)");
        return new Response(challenge, { status: 200 });
      }
      // Also try timingSafeEqual for tokens of the same length
      if (token.length === expectedToken.length) {
        try {
          if (crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expectedToken))) {
            console.log("[FB-WEBHOOK] ✅ Webhook verified successfully (timingSafeEqual)");
            return new Response(challenge, { status: 200 });
          }
        } catch (e) {
          // Ignore — will fall through to "not equal"
        }
      }
    }

    console.warn("[FB-WEBHOOK] ❌ Verification failed — token mismatch");
    console.warn("[FB-WEBHOOK] Received:", token.substring(0, 4) + "..." + token.slice(-4));
    expectedTokens.forEach((t, i) => {
      console.warn(`[FB-WEBHOOK] Expected ${i+1}:`, t.substring(0, 4) + "..." + t.slice(-4));
    });
  }

  console.warn("[FB-WEBHOOK] ❌ Verification failed — mode or token missing");
  return NextResponse.json({ error: "Forbidden" }, { status: 403 });
}

/**
 * POST — Handle incoming Facebook Messenger messages
 * 
 * Flow: Customer sends FB message → Meta delivers here → we store + AI replies → 
 * reply shows up in customer's Messenger inbox
 */
export async function POST(request) {
  const rawBody = await request.text();
  const headersList = await headers();
  const signature = headersList.get("x-hub-signature-256");
  const ip = request.headers.get("x-forwarded-for") || "unknown";

  // Verify the webhook signature securely
  if (!verifyMetaSignature(rawBody, signature, process.env.META_APP_SECRET)) {
    console.error("[FB-WEBHOOK] Invalid Facebook webhook signature");
    await logSecurityEvent({
      eventType: "invalid_hmac",
      ipAddress: ip,
      route: "/api/webhooks/facebook",
      details: { channel: "facebook" }
    });
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  const body = JSON.parse(rawBody);

  // Verify this is a page event (Messenger)
  if (body.object !== "page") {
    return NextResponse.json({ status: "not_page" });
  }

  const parsed = parseFacebookWebhook(body);
  const parsedComments = parseFacebookCommentWebhook(body);

  if ((!parsed || parsed.length === 0) && parsedComments.length === 0) {
    return NextResponse.json({ status: "ok" });
  }

  // Process ALL parsed Messenger DM events (preserved, with atomic claim deduplication)
  for (const event of parsed || []) {
    if (event.type !== "message") {
      continue;
    }

    try {
      // Look up the account that this page belongs to
      // Handle duplicate page_ids gracefully by preferring accounts with valid tokens
      const { data: accounts } = await getSupabase()
        .from("accounts")
        .select("id, facebook_access_token")
        .eq("facebook_page_id", event.pageId);

      if (!accounts || accounts.length === 0) {
        console.error("[FB-WEBHOOK] No account found for facebook_page_id:", event.pageId);
        continue;
      }

      if (accounts.length > 1) {
        console.warn(`[FB-WEBHOOK] Multiple accounts (${accounts.length}) share facebook_page_id: ${event.pageId}. Picking the one with a valid access token.`);
      }

      // Prefer the account that has a valid access token
      const account = accounts.find(a => a.facebook_access_token) || accounts[0];

      // Decrypt the token (no-op if plaintext — backward compatible)
      const fbAccessToken = account?.facebook_access_token
        ? decryptToken(account.facebook_access_token)
        : null;

      if (!fbAccessToken) {
        console.warn("[FB-WEBHOOK] No Facebook token found for page:", event.pageId);
        console.warn("[FB-WEBHOOK] Message will still be processed & stored, but replies cannot be delivered");
      } else {
        console.log("[FB-WEBHOOK] ✅ Facebook token found and decrypted for page:", event.pageId);
      }

      // Try to get the sender's profile (only if we have a token)
      let profile = null;
      if (fbAccessToken) {
        try {
          profile = await getUserProfile({
            userId: event.senderId,
            accessToken: fbAccessToken,
          });
        } catch (profileErr) {
          console.warn("[FB-WEBHOOK] Could not fetch profile:", profileErr.message);
        }
      }

      // Extract media URLs from attachments
      const mediaUrls = (event.attachments || [])
        .filter((a) => a.type === "image" || a.type === "video")
        .map((a) => a.payload?.url)
        .filter(Boolean);

      // Process through the shared pipeline — ALWAYS, even without token
      // Pass the DECRYPTED token so the processor can deliver replies
      const dmEventId =
        event.messageId ||
        `fb:message:${event.pageId}:${event.senderId}:${event.timestamp || "0"}`;

      const dmLease = await claimWebhookEvent({
        provider: "facebook",
        externalEventId: dmEventId,
        accountId: account.id,
        payload: { channel: "facebook", pageId: event.pageId, messageId: event.messageId },
      });

      if (!dmLease.claimed) {
        continue;
      }

      try {
        await processIncomingMessage({
          senderId: event.senderId,
          senderName: profile?.name || null,
          senderProfilePic: profile?.profile_pic || null,
          text: event.text,
          mediaUrls,
          channel: "facebook",
          pageId: event.pageId,
          platformMessageId: event.messageId,
          accessToken: fbAccessToken,
          accountId: account.id,
        });
        await completeWebhookEvent(dmLease.eventId);
        console.log(`[FB-WEBHOOK] Processed message from ${event.senderId}: "${event.text?.substring(0, 50)}..."`);
      } catch (dmErr) {
        await failWebhookEvent(dmLease.eventId, dmErr.message, {
          attempts: dmLease.attempts,
          maxAttempts: dmLease.maxAttempts,
        });
        throw dmErr;
      }

    } catch (err) {
      console.error("[FB-WEBHOOK] Error processing Facebook message:", err.message);
    }
  }

  // Process Facebook Page `feed` comment events (after HMAC signature validation)
  for (const commentEvent of parsedComments) {
    try {
      const { data: accounts } = await getSupabase()
        .from("accounts")
        .select("id, facebook_page_id, facebook_access_token")
        .eq("facebook_page_id", commentEvent.connectedAccountId);

      if (!accounts || accounts.length === 0) {
        console.warn("[FB-WEBHOOK] No account found for FB Page comment:", commentEvent.connectedAccountId);
        continue;
      }

      const account = accounts.find((a) => a.facebook_access_token) || accounts[0];
      const fbAccessToken = account?.facebook_access_token
        ? decryptToken(account.facebook_access_token)
        : null;

      // Unknown verbs are logged and safely acknowledged without claiming or mutating
      if (!commentEvent.verb) {
        console.warn("[FB-WEBHOOK] Ignoring unknown Facebook comment verb:", commentEvent.rawVerb);
        continue;
      }

      const lease = await claimWebhookEvent({
        provider: "facebook_comment",
        externalEventId: commentEvent.externalEventId,
        accountId: account.id,
        payload: {
          channel: "facebook",
          pageId: commentEvent.connectedAccountId,
          commentId: commentEvent.commentId,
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
          account,
          event: commentEvent,
          accessToken: fbAccessToken,
        });
        await completeWebhookEvent(lease.eventId);
      } catch (procErr) {
        await failWebhookEvent(lease.eventId, procErr.message, {
          attempts: lease.attempts,
          maxAttempts: lease.maxAttempts,
        });
        console.error("[FB-WEBHOOK] Error processing Facebook comment:", procErr.message);
      }
    } catch (err) {
      console.error("[FB-WEBHOOK] Comment outer error:", err.message);
    }
  }

  // Always return 200 to prevent Meta from retrying
  return NextResponse.json({ status: "ok" });
}
