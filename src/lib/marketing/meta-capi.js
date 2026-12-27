/**
 * Server-Side Meta Conversions API (CAPI) v25.0 for DM & Storefront Purchases
 *
 * Gives Sellora merchants a killer advantage over standard store builders:
 * whenever Sellora AI closes an order in Instagram, Facebook Messenger, or
 * WhatsApp DMs (or when an InstaPay order is approved), Sellora fires a
 * deduplicated server-side `Purchase` event back to Meta Ads so their ad
 * algorithm optimizes for REAL chat-closed purchases!
 *
 * Privacy: All PII (phone, email, name, country) is normalized and SHA-256
 * hashed before leaving the server. Never sends raw tokens or raw PII.
 */

import crypto from "crypto";
import { decryptToken } from "@/lib/token-encryption";

const META_CAPI_VERSION = "v25.0";

export function sha256Normalized(value) {
  const clean = String(value || "").trim().toLowerCase();
  if (!clean) return null;
  return crypto.createHash("sha256").update(clean, "utf8").digest("hex");
}

export function normalizeEgyptPhoneForCapi(phone = "") {
  const digits = String(phone || "").replace(/[^\d]/g, "");
  if (!digits) return null;
  if (digits.startsWith("0") && digits.length === 11) return `20${digits.slice(1)}`;
  if (digits.startsWith("1") && digits.length === 10) return `20${digits}`;
  return digits;
}

/**
 * Build the Meta Conversions API `Purchase` payload (exported for unit testing).
 */
export function buildMetaCapiPurchasePayload({
  order,
  customer = {},
  sourceUrl = null,
  actionSource = "chat",
  testEventCode = null,
}) {
  const phoneHash = sha256Normalized(normalizeEgyptPhoneForCapi(customer?.phone || order?.customer_phone || ""));
  const emailHash = sha256Normalized(customer?.email || "");
  const nameParts = String(customer?.name || "").trim().split(/\s+/).filter(Boolean);
  const fnHash = nameParts[0] ? sha256Normalized(nameParts[0]) : null;
  const lnHash = nameParts.length > 1 ? sha256Normalized(nameParts.slice(1).join(" ")) : null;
  const countryHash = sha256Normalized("eg");

  const userData = {};
  if (phoneHash) userData.ph = [phoneHash];
  if (emailHash) userData.em = [emailHash];
  if (fnHash) userData.fn = [fnHash];
  if (lnHash) userData.ln = [lnHash];
  if (countryHash) userData.country = [countryHash];
  if (customer?.id) userData.external_id = [sha256Normalized(customer.id)];

  const items = Array.isArray(order?.items) ? order.items : [];
  const contents = items.map((item) => ({
    id: String(item.product_id || item.name || "item"),
    quantity: Number(item.quantity ?? item.qty ?? 1),
    item_price: Number(item.price || 0),
  }));

  const event = {
    event_name: "Purchase",
    event_time: Math.floor(Date.now() / 1000),
    event_id: `sellora_order_${order?.id || order?.order_number || Date.now()}`,
    action_source: actionSource === "website" ? "website" : "chat",
    ...(sourceUrl ? { event_source_url: sourceUrl } : {}),
    user_data: userData,
    custom_data: {
      currency: String(order?.currency || "EGP").toUpperCase(),
      value: Number(order?.total || 0),
      order_id: String(order?.order_number || order?.id || ""),
      content_type: "product",
      contents,
      num_items: contents.reduce((sum, c) => sum + c.quantity, 0) || 1,
    },
  };

  return {
    data: [event],
    ...(testEventCode ? { test_event_code: testEventCode } : {}),
  };
}

/**
 * Best-effort server-side dispatch of a Meta CAPI Purchase event.
 * Reads `meta_pixel_id` and `meta_capi_token` from `accounts.settings`.
 * Never throws or blocks order creation.
 */
export async function fireMetaCapiPurchase({
  db,
  accountId,
  order,
  customer = null,
  actionSource = "chat",
  fetchImpl = fetch,
}) {
  if (!db || !accountId || !order) return { sent: false, reason: "missing_inputs" };
  try {
    const { data: account } = await db
      .from("accounts")
      .select("settings")
      .eq("id", accountId)
      .maybeSingle();

    const settings = account?.settings && typeof account.settings === "object" ? account.settings : {};
    const pixelId = String(settings.meta_pixel_id || "").trim();
    const rawToken = settings.meta_capi_token ? String(settings.meta_capi_token).trim() : "";
    const testEventCode = settings.meta_capi_test_code ? String(settings.meta_capi_test_code).trim() : null;

    if (!pixelId || !rawToken) {
      return { sent: false, reason: "not_configured" };
    }

    const accessToken = decryptToken(rawToken);
    if (!accessToken) return { sent: false, reason: "invalid_token" };

    let resolvedCustomer = customer;
    if (!resolvedCustomer && order.customer_id) {
      const { data: c } = await db
        .from("customers")
        .select("id, name, phone, email")
        .eq("id", order.customer_id)
        .eq("account_id", accountId)
        .maybeSingle();
      resolvedCustomer = c || {};
    }

    const payload = buildMetaCapiPurchasePayload({
      order,
      customer: resolvedCustomer || {},
      actionSource,
      testEventCode,
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const url = `https://graph.facebook.com/${META_CAPI_VERSION}/${encodeURIComponent(pixelId)}/events?access_token=${encodeURIComponent(accessToken)}`;
      const res = await fetchImpl(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        console.warn("[META-CAPI] Non-2xx response:", res.status, errText.slice(0, 200));
        return { sent: false, status: res.status };
      }
      return { sent: true, eventId: payload.data[0].event_id };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    console.warn("[META-CAPI] Failed to dispatch Purchase event:", err?.message);
    return { sent: false, error: err?.message };
  }
}
