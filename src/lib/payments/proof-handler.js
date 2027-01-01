/**
 * Shared Payment Proof & Merchant Verification Pipeline
 *
 * Centralizes InstaPay / Mobile Wallet / Bank Transfer receipt handling across:
 *  1. POST /api/orders/verify-payment-screenshot (dashboard or checkout upload)
 *  2. Chat image attachments in src/lib/channels/processor.js (auto-linking to open electronic orders)
 *  3. PATCH /api/orders/manage (merchant approval / rejection -> customer notification)
 *
 * SAFETY INVARIANT (Phase 5.4):
 *  OCR/VLM NEVER independently marks an order as `paid`.
 *  Uploading a payment proof ALWAYS transitions the order to `pending_verification`
 *  with `payment_verified_by_ocr: false` and `requires_human_approval: true`.
 */

import { notify } from "@/lib/notifications";
import { decryptToken } from "@/lib/token-encryption";
import { sendMessage } from "@/lib/channels/meta";
import { sendWhatsAppMessage } from "@/lib/whatsapp";
import { persistConversationState } from "@/lib/ai/conversation-state";
import { detectCustomerLanguage } from "@/lib/ai/security";

export const ELECTRONIC_PAYMENT_METHODS = [
  "instapay",
  "vodafone_cash",
  "wallet",
  "bank_transfer",
];

const PAYMENT_OCR_PROMPT = `You are a payment verification assistant. Analyze this payment screenshot (could be InstaPay, Vodafone Cash, Etisalat Cash, Orange Cash, bank transfer, or any Egyptian/MENA payment app).

Extract the following information:
1. Transaction Reference Number (look for #REF, transaction ID, reference number, process number)
2. Amount Paid (the exact amount transferred)
3. Sender phone/account (if visible)
4. Recipient name/account (if visible)
5. Date/time of transfer (if visible)
6. Payment method/app name (InstaPay, Vodafone Cash, etc.)

Return ONLY a JSON object with this exact format:
{
  "transaction_ref": "string or null",
  "amount": "number or null",
  "sender_phone": "string or null",
  "recipient": "string or null",
  "date": "string or null",
  "payment_method": "string or null",
  "confidence": "high|medium|low",
  "notes": "any observations"
}

If the image is not a payment screenshot, return: {"error": "not_a_payment_screenshot"}`;

/**
 * Default VLM/OCR extractor using z-ai-web-dev-sdk.
 * Gracefully degrades to manual review if VLM is unavailable.
 */
async function defaultOcrRunner(imageUrl) {
  try {
    const ZAI = (await import("z-ai-web-dev-sdk")).default;
    const zai = await ZAI.create();
    const response = await zai.chat.completions.createVision({
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: PAYMENT_OCR_PROMPT },
            { type: "image_url", image_url: { url: imageUrl } },
          ],
        },
      ],
      thinking: { type: "disabled" },
    });

    const content = response?.choices?.[0]?.message?.content || "";
    const jsonMatch = content.match(/\{[\s\S]*\}/);
    return jsonMatch ? JSON.parse(jsonMatch[0]) : { error: "parse_failed", raw: content };
  } catch (err) {
    console.warn("[PAYMENT-PROOF] VLM OCR unavailable, falling back to manual merchant review:", err?.message);
    return {
      error: "ocr_unavailable",
      notes: "Automatic screenshot reading unavailable; manual merchant verification required.",
      confidence: "low",
    };
  }
}

/**
 * Analyze a payment screenshot, check for duplicate transaction references,
 * attach it to the order with `payment_status = 'pending_verification'`,
 * update conversation state, and notify the merchant.
 *
 * NEVER marks an order `paid` automatically.
 */
export async function analyzeAndAttachPaymentProof({
  db,
  accountId,
  order,
  imageUrl,
  actorId = null,
  conversationId = null,
  ocrRunner = null,
}) {
  if (!db || !accountId || !order?.id || !imageUrl) {
    throw new Error("db, accountId, order, and imageUrl are required");
  }

  const runOcr = typeof ocrRunner === "function" ? ocrRunner : defaultOcrRunner;
  const ocrResult = (await runOcr(imageUrl)) || { error: "empty_ocr_result" };

  let ocrAssessment = "needs_review";
  let amountMatch = false;
  let duplicateRefDetected = false;
  let duplicateOrderNumber = null;

  const extractedRef = ocrResult?.transaction_ref
    ? String(ocrResult.transaction_ref).trim()
    : null;

  // Check for reused/duplicate transaction references across this merchant's orders
  if (extractedRef) {
    const { data: priorOrders } = await db
      .from("orders")
      .select("id, order_number, payment_ocr_result")
      .eq("account_id", accountId)
      .neq("id", order.id)
      .not("payment_ocr_result", "is", null)
      .limit(100);

    for (const prior of priorOrders || []) {
      const priorRef = prior?.payment_ocr_result?.transaction_ref
        ? String(prior.payment_ocr_result.transaction_ref).trim()
        : null;
      if (priorRef && priorRef.toLowerCase() === extractedRef.toLowerCase()) {
        duplicateRefDetected = true;
        duplicateOrderNumber = prior.order_number;
        break;
      }
    }
  }

  if (ocrResult.amount !== undefined && ocrResult.amount !== null && !ocrResult.error) {
    const extractedAmount = parseFloat(String(ocrResult.amount).replace(/[^\d.]/g, ""));
    const orderTotal = parseFloat(order.total);
    if (!Number.isNaN(extractedAmount) && !Number.isNaN(orderTotal)) {
      amountMatch = Math.abs(extractedAmount - orderTotal) < 1;
      ocrAssessment = duplicateRefDetected
        ? "duplicate_reference_flagged"
        : amountMatch
        ? "ocr_matched_awaiting_merchant_approval"
        : "amount_mismatch";
    }
  } else if (duplicateRefDetected) {
    ocrAssessment = "duplicate_reference_flagged";
  } else if (ocrResult.error === "ocr_unavailable") {
    ocrAssessment = "ocr_unavailable_manual_review";
  }

  const result = {
    ...ocrResult,
    order_total: order.total,
    currency: order.currency || "EGP",
    amount_match: amountMatch,
    duplicate_reference_detected: duplicateRefDetected,
    duplicate_order_number: duplicateOrderNumber,
    // SAFETY INVARIANT: OCR NEVER independently marks an order as paid.
    verification_status: "pending_verification",
    ocr_assessment: ocrAssessment,
    requires_human_approval: true,
    analyzed_at: new Date().toISOString(),
    ...(actorId ? { analyzed_by: actorId } : {}),
  };

  await db
    .from("orders")
    .update({
      payment_screenshot_url: imageUrl,
      payment_ocr_result: result,
      payment_verified_by_ocr: false,
      payment_status: "pending_verification",
      updated_at: new Date().toISOString(),
    })
    .eq("id", order.id)
    .eq("account_id", accountId);

  // Sync conversation state if available (best-effort)
  if (conversationId) {
    await persistConversationState(db, accountId, conversationId, {
      stage: "payment_verification",
      active_order_id: order.id,
      updated_at: new Date().toISOString(),
    }).catch(() => {});
  }

  // Notify business owner to review and approve/reject payment proof
  notify(accountId, {
    category: "orders",
    type: duplicateRefDetected ? "payment_proof_flagged" : "payment_proof_submitted",
    title: duplicateRefDetected
      ? `Reused payment reference on Order #${order.order_number}`
      : `Payment proof awaiting approval — Order #${order.order_number}`,
    message: duplicateRefDetected
      ? `Transaction ref ${extractedRef} was already used on Order #${duplicateOrderNumber}. Manual review required.`
      : amountMatch
      ? `OCR matched ${order.total} ${order.currency || "EGP"}. Please verify your account and approve payment.`
      : `Payment screenshot uploaded (${ocrAssessment}). Please verify manually in Orders.`,
    priority: duplicateRefDetected || !amountMatch ? "high" : "medium",
    actionUrl: "/dashboard/orders",
    related_id: order.id,
    related_type: "order",
  }).catch(() => {});

  return {
    payment_status: "pending_verification",
    requires_human_approval: true,
    result,
  };
}

/**
 * Build a natural localized reply acknowledging receipt of a payment screenshot in chat.
 */
export function buildProofReceivedMessage(orderNumber, lang = "en") {
  if (lang === "ar") {
    return `تم استلام إثبات الدفع للطلب #${orderNumber} بنجاح! ✅ فريقنا بيراجع التحويل حالياً وهنأكدلك الطلب في أقرب وقت.`;
  }
  if (lang === "franco") {
    return `Tamam, estalamna surat el tahweel lel order #${orderNumber} ✅ El team beyrage3ha delwa2ty w han2akedlak el order awel ma yetrage3.`;
  }
  return `Thanks! We've received your payment proof for Order #${orderNumber}. Our team is verifying the transfer now and will confirm your order shortly.`;
}

/**
 * Build a natural localized customer notification when the merchant approves or rejects payment proof.
 */
export function buildPaymentDecisionMessage(orderNumber, decision, lang = "en", total = null, currency = "EGP") {
  const totalText = total !== null && total !== undefined ? ` (${total} ${currency})` : "";
  if (decision === "approve") {
    if (lang === "ar") {
      return `تم تأكيد الدفع للطلب #${orderNumber}${totalText} بنجاح! 🎉 طلبك الآن مؤكد وجاري تجهيزه.`;
    }
    if (lang === "franco") {
      return `El daf3 lel order #${orderNumber}${totalText} et2aked benaga7! 🎉 Orderak delwa2ty confirmed w beyetgahhez.`;
    }
    return `Your payment for Order #${orderNumber}${totalText} has been verified and confirmed! 🎉 We're preparing your order now.`;
  }

  // reject
  if (lang === "ar") {
    return `لم نتمكن من تأكيد إثبات الدفع للطلب #${orderNumber}. من فضلك ابعتلنا صورة أوضح للتحويل أو رقم العملية للتأكد.`;
  }
  if (lang === "franco") {
    return `Ma2dernash net2aked men surat el daf3 lel order #${orderNumber}. Momken teb3atlana sura awda7 lel tahweel aw ra2am el 3amaleya?`;
  }
  return `We couldn't verify the payment screenshot for Order #${orderNumber}. Please send a clearer transfer receipt or transaction reference so we can confirm your order.`;
}

/**
 * Deliver a channel message to a customer across WhatsApp, Instagram, Facebook, or Telegram.
 */
async function deliverChannelMessage({ db, accountId, channel, recipientId, text, pageId = null, accessToken = null }) {
  if (!recipientId || !text) return false;
  try {
    if (channel === "telegram") {
      const { data: acc } = await db
        .from("accounts")
        .select("telegram_bot_token")
        .eq("id", accountId)
        .maybeSingle();
      if (!acc?.telegram_bot_token) return false;
      const { sendTelegramMessage } = await import("@/lib/telegram");
      await sendTelegramMessage({
        botToken: decryptToken(acc.telegram_bot_token),
        chatId: recipientId,
        text,
      });
      return true;
    }

    if (channel === "whatsapp") {
      const { data: acc } = await db
        .from("accounts")
        .select("whatsapp_access_token, whatsapp_phone_number_id, whatsapp_connected")
        .eq("id", accountId)
        .maybeSingle();
      const tok = accessToken || (acc?.whatsapp_access_token ? decryptToken(acc.whatsapp_access_token) : null);
      const pnId = pageId || acc?.whatsapp_phone_number_id;
      if (!tok || !pnId) return false;
      await sendWhatsAppMessage({ to: recipientId, message: text, phoneNumberId: pnId, accessToken: tok });
      return true;
    }

    if (channel === "instagram" || channel === "facebook") {
      let tok = accessToken;
      let pid = pageId;
      if (!tok || !pid) {
        const cols =
          channel === "instagram"
            ? "instagram_access_token, instagram_account_id, instagram_page_id"
            : "facebook_access_token, facebook_page_id";
        const { data: acc } = await db.from("accounts").select(cols).eq("id", accountId).maybeSingle();
        if (channel === "instagram") {
          tok = tok || (acc?.instagram_access_token ? decryptToken(acc.instagram_access_token) : null);
          pid = pid || acc?.instagram_account_id || acc?.instagram_page_id;
        } else {
          tok = tok || (acc?.facebook_access_token ? decryptToken(acc.facebook_access_token) : null);
          pid = pid || acc?.facebook_page_id;
        }
      }
      if (!tok || !pid) return false;
      await sendMessage({ recipientId, message: text, pageId: pid, accessToken: tok });
      return true;
    }
  } catch (err) {
    console.warn(`[PAYMENT-PROOF] Channel delivery failed (${channel}):`, err?.message);
  }
  return false;
}

/**
 * When a customer sends an image in chat while they have an open electronic-payment order
 * awaiting payment, automatically attach it as payment proof (`pending_verification`),
 * notify the merchant, and reply naturally to the customer.
 */
export async function maybeHandleChatPaymentProof({
  db,
  account,
  customer,
  conversation,
  text = "",
  mediaUrls = [],
  channel,
  pageId = null,
  accessToken = null,
  senderId,
  ocrRunner = null,
}) {
  if (!mediaUrls || mediaUrls.length === 0 || !customer?.id || !account?.id) {
    return { handled: false };
  }

  // Look for the most recent open electronic-payment order for this customer
  const { data: openOrders } = await db
    .from("orders")
    .select("id, account_id, order_number, total, currency, status, payment_method, payment_status")
    .eq("account_id", account.id)
    .eq("customer_id", customer.id)
    .in("payment_method", ELECTRONIC_PAYMENT_METHODS)
    .in("payment_status", ["awaiting_payment", "pending", "failed"])
    .not("status", "in", "(cancelled,delivered,returned)")
    .order("created_at", { ascending: false })
    .limit(1);

  const openOrder = openOrders?.[0];
  if (!openOrder) return { handled: false };

  const imageUrl = mediaUrls[0];
  const proofOutcome = await analyzeAndAttachPaymentProof({
    db,
    accountId: account.id,
    order: openOrder,
    imageUrl,
    conversationId: conversation?.id || null,
    ocrRunner,
  });

  const savedLang = conversation?.metadata?.sales_state?.preferred_language;
  const lang = text ? detectCustomerLanguage(text) : savedLang || "en";
  const ackReply = buildProofReceivedMessage(openOrder.order_number, lang);

  const delivered = await deliverChannelMessage({
    db,
    accountId: account.id,
    channel,
    recipientId: senderId,
    text: ackReply,
    pageId,
    accessToken,
  });

  if (conversation?.id) {
    await db
      .from("messages")
      .insert({
        conversation_id: conversation.id,
        account_id: account.id,
        direction: "outgoing",
        content: ackReply,
        type: "text",
        is_ai: true,
        delivery_status: delivered ? "delivered" : "failed",
      })
      .catch(() => {});
  }

  return {
    handled: true,
    orderId: openOrder.id,
    orderNumber: openOrder.order_number,
    delivered,
    ...proofOutcome,
  };
}

/**
 * Notify the customer on their messaging channel when the merchant explicitly approves or rejects
 * a submitted payment proof, and sync the conversation's persistent sales state.
 */
export async function notifyCustomerOnPaymentDecision({
  db,
  accountId,
  order,
  decision,
  deliverer = null,
}) {
  if (!db || !accountId || !order?.customer_id || !["approve", "reject"].includes(decision)) {
    return { notified: false };
  }

  try {
    const { data: customer } = await db
      .from("customers")
      .select("id, platform_id, phone, channel")
      .eq("id", order.customer_id)
      .eq("account_id", accountId)
      .maybeSingle();

    if (!customer) return { notified: false };

    const { data: conv } = await db
      .from("conversations")
      .select("id, channel, metadata")
      .eq("account_id", accountId)
      .eq("customer_id", order.customer_id)
      .order("last_message_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    const channel = conv?.channel || order.channel || customer.channel;
    const recipientId = customer.platform_id || (channel === "whatsapp" ? customer.phone : null);
    const lang = conv?.metadata?.sales_state?.preferred_language || "en";
    const text = buildPaymentDecisionMessage(
      order.order_number,
      decision,
      lang,
      order.total,
      order.currency || "EGP"
    );

    const delivered =
      typeof deliverer === "function"
        ? await deliverer({ channel, recipientId, text })
        : await deliverChannelMessage({ db, accountId, channel, recipientId, text });

    if (conv?.id) {
      await db
        .from("messages")
        .insert({
          conversation_id: conv.id,
          account_id: accountId,
          direction: "outgoing",
          content: text,
          type: "text",
          is_ai: false,
          delivery_status: delivered ? "delivered" : "failed",
        })
        .catch(() => {});

      await persistConversationState(db, accountId, conv.id, {
        ...(conv?.metadata?.sales_state || {}),
        stage: decision === "approve" ? "order_confirmed" : "awaiting_payment",
        active_order_id: order.id,
        updated_at: new Date().toISOString(),
      }).catch(() => {});
    }

    return { notified: true, delivered, channel, message: text };
  } catch (err) {
    console.warn("[PAYMENT-PROOF] Customer decision notification failed:", err?.message);
    return { notified: false, error: err?.message };
  }
}
