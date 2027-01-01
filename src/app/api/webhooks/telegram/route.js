import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import crypto from 'crypto';
import {
  parseTelegramUpdate,
  downloadTelegramFile,
  answerCallbackQuery,
  deriveTelegramWebhookSecret,
} from '@/lib/telegram';
import { decryptToken } from '@/lib/token-encryption';
import { processIncomingMessage } from '@/lib/channels/processor';
import { notify } from '@/lib/notifications';

let _admin = null;
function admin() {
  if (!_admin) _admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  return _admin;
}

function safeEqual(a, b) {
  if (!a || !b) return false;
  const ba = Buffer.from(String(a), 'utf8');
  const bb = Buffer.from(String(b), 'utf8');
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

export async function POST(req) {
  try {
    const body = await req.json();
    const message = parseTelegramUpdate(body);

    if (!message) {
      return NextResponse.json({ ok: true });
    }

    const db = admin();
    const url = new URL(req.url);
    const accountParam = url.searchParams.get('account');
    const legacyTokenParam = url.searchParams.get('token');
    const headerSecret = req.headers.get('x-telegram-bot-api-secret-token');

    let account = null;
    let botToken = null;

    if (accountParam) {
      // Preferred secure path: ?account=<accountId> + verified X-Telegram-Bot-Api-Secret-Token
      const { data: acc } = await db
        .from('accounts')
        .select('id, telegram_bot_token')
        .eq('id', accountParam)
        .eq('telegram_connected', true)
        .maybeSingle();

      if (!acc?.telegram_bot_token) {
        return NextResponse.json({ ok: true });
      }
      const decrypted = decryptToken(acc.telegram_bot_token);
      const expectedSecret = deriveTelegramWebhookSecret(acc.id, decrypted);
      if (!safeEqual(headerSecret, expectedSecret)) {
        console.warn('[TG-WEBHOOK] Invalid secret token header for account', accountParam);
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
      }
      account = acc;
      botToken = decrypted;
    } else if (legacyTokenParam) {
      // Backward-compatible path for webhooks registered before secret_token migration
      const { data: connectedAccounts } = await db
        .from('accounts')
        .select('id, telegram_bot_token')
        .eq('telegram_connected', true);

      const matched = (connectedAccounts || []).find(
        (acc) => acc.telegram_bot_token && safeEqual(decryptToken(acc.telegram_bot_token), legacyTokenParam)
      );
      if (!matched) {
        console.warn('[TG-WEBHOOK] No account found for legacy bot token');
        return NextResponse.json({ ok: true });
      }
      account = matched;
      botToken = legacyTokenParam;
    } else {
      return NextResponse.json({ ok: true });
    }

    // Download media if present
    let mediaUrls = [];
    let mediaType = null;
    if (message.mediaId && message.mediaUrl) {
      try {
        const { buffer, mimeType } = await downloadTelegramFile({ botToken, fileId: message.MediaId || message.mediaUrl });
        const ext = mimeType.split('/')[1] || 'bin';
        const fileName = `inbound/${account.id}/${Date.now()}-tg.${ext}`;
        const { error: uploadError } = await db.storage.from('message-media').upload(fileName, buffer, { contentType: mimeType });
        if (!uploadError) {
          const { data: urlData } = db.storage.from('message-media').getPublicUrl(fileName);
          mediaUrls = [urlData.publicUrl];
          mediaType = message.mediaType;
        }
      } catch (e) {
        console.warn('[TG-WEBHOOK] Media download failed:', e.message);
      }
    }

    // Answer callback query (removes loading spinner on button)
    if (message.isCallback && message.callbackQueryId) {
      try {
        await answerCallbackQuery({ botToken, callbackQueryId: message.callbackQueryId });
      } catch (e) {}
    }

    // Translate callback data to readable text for the AI
    let textForAI = message.text;
    if (message.isCallback && message.text) {
      const cb = message.text;
      if (cb === 'pay_cod') textForAI = 'Cash on Delivery';
      else if (cb === 'pay_vodafone_cash') textForAI = 'Vodafone Cash';
      else if (cb === 'pay_instapay') textForAI = 'InstaPay';
      else if (cb === 'confirm_yes') textForAI = 'yes, I confirm the order';
      else if (cb === 'confirm_no') textForAI = 'no, cancel the order';
      else if (cb.startsWith('variant_')) textForAI = `I want this variant`; // AI will see the variant in context
      else textForAI = cb.replace(/_/g, ' ');
    }

    await processIncomingMessage({
      senderId: message.from,
      senderName: message.fromName,
      text: textForAI,
      mediaUrls,
      mediaType,
      channel: 'telegram',
      pageId: botToken,
      platformMessageId: message.messageId,
      accessToken: botToken,
      accountId: account.id,
    });

    // Fire notification
    notify(account.id, {
      category: 'messages',
      type: 'new_message',
      title: `New Telegram message from ${message.fromName}`,
      message: (message.text || '').slice(0, 100),
      actionUrl: '/dashboard/conversations',
    }).catch(() => {});

    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error('[TG-WEBHOOK] Error:', err.message);
    return NextResponse.json({ ok: true }); // Always return 200 to prevent retries
  }
}
