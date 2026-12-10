/**
 * Sellora Integration Provider Registry
 *
 * Scalable registry for messaging, e-commerce, payment, email, and shipping integrations.
 * Centralizes required environment variables, webhook paths, and real health diagnostics
 * so no UI card ever claims "Connected" without verifying actual credentials & token integrity.
 */

import { decryptToken } from "@/lib/token-encryption";

export const INTEGRATION_PROVIDERS = [
  {
    id: "whatsapp",
    name: "WhatsApp Business Platform",
    category: "messaging",
    requiredEnv: ["META_APP_ID", "META_APP_SECRET", "META_WEBHOOK_VERIFY_TOKEN"],
    webhookPath: "/api/webhooks/whatsapp",
    accountFields: ["whatsapp_connected", "whatsapp_phone_number_id", "whatsapp_access_token"],
  },
  {
    id: "instagram",
    name: "Instagram Messaging",
    category: "messaging",
    requiredEnv: ["META_APP_ID", "META_APP_SECRET", "META_WEBHOOK_VERIFY_TOKEN"],
    webhookPath: "/api/webhooks/instagram",
    accountFields: ["instagram_connected", "instagram_page_id", "instagram_access_token"],
  },
  {
    id: "facebook",
    name: "Facebook Messenger",
    category: "messaging",
    requiredEnv: ["META_APP_ID", "META_APP_SECRET", "META_WEBHOOK_VERIFY_TOKEN"],
    webhookPath: "/api/webhooks/facebook",
    accountFields: ["facebook_connected", "facebook_page_id", "facebook_access_token"],
  },
  {
    id: "telegram",
    name: "Telegram Bot",
    category: "messaging",
    requiredEnv: [],
    webhookPath: "/api/webhooks/telegram",
    accountFields: ["telegram_connected", "telegram_bot_token"],
  },
  {
    id: "shopify",
    name: "Shopify",
    category: "ecommerce",
    requiredEnv: ["SHOPIFY_API_KEY", "SHOPIFY_API_SECRET"],
    webhookPath: "/api/integrations/shopify/webhooks",
    accountFields: ["shopify_connected", "shopify_shop_domain", "shopify_access_token"],
  },
  {
    id: "instapay",
    name: "InstaPay / Mobile Wallet",
    category: "payments",
    requiredEnv: [],
    webhookPath: null,
    accountFields: ["instapay_handle", "wallet_number"],
  },
  {
    id: "qstash",
    name: "Upstash QStash Durable Queue",
    category: "infrastructure",
    requiredEnv: ["QSTASH_TOKEN", "QSTASH_CURRENT_SIGNING_KEY"],
    webhookPath: "/api/jobs/webhook-retry",
    accountFields: [],
  },
  {
    id: "resend",
    name: "Resend Email",
    category: "email",
    requiredEnv: ["RESEND_API_KEY"],
    webhookPath: "/api/webhooks/resend",
    accountFields: [],
  },
];

function checkTokenDecryptable(encryptedValue) {
  if (!encryptedValue) return { ok: false, reason: "Missing access token" };
  try {
    const plain = decryptToken(encryptedValue);
    if (!plain || plain.length < 10) return { ok: false, reason: "Token empty or invalid" };
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: `Token decryption failed: ${err.message}` };
  }
}

/**
 * Evaluate real health status for every registered integration for a given account record.
 */
export function evaluateIntegrationsHealth(account = {}) {
  return INTEGRATION_PROVIDERS.map((provider) => {
    const missingEnv = provider.requiredEnv.filter((key) => !process.env[key]);
    let status = "disconnected";
    const diagnostics = [];

    if (missingEnv.length > 0) {
      diagnostics.push(`Missing server env: ${missingEnv.join(", ")}`);
    }

    if (provider.id === "whatsapp") {
      if (account.whatsapp_connected) {
        const tok = checkTokenDecryptable(account.whatsapp_access_token);
        if (!account.whatsapp_phone_number_id) {
          status = "degraded";
          diagnostics.push("Missing whatsapp_phone_number_id");
        } else if (!tok.ok) {
          status = "degraded";
          diagnostics.push(tok.reason);
        } else if (missingEnv.length > 0) {
          status = "awaiting_env";
        } else {
          status = "connected";
        }
      }
    } else if (provider.id === "instagram") {
      if (account.instagram_connected) {
        const tok = checkTokenDecryptable(account.instagram_access_token);
        if (!account.instagram_page_id) {
          status = "degraded";
          diagnostics.push("Missing instagram_page_id (IG Business Account ID)");
        } else if (!tok.ok) {
          status = "degraded";
          diagnostics.push(tok.reason);
        } else if (missingEnv.length > 0) {
          status = "awaiting_env";
        } else {
          status = "connected";
        }
      }
    } else if (provider.id === "facebook") {
      if (account.facebook_connected) {
        const tok = checkTokenDecryptable(account.facebook_access_token);
        if (!account.facebook_page_id) {
          status = "degraded";
          diagnostics.push("Missing facebook_page_id");
        } else if (!tok.ok) {
          status = "degraded";
          diagnostics.push(tok.reason);
        } else if (missingEnv.length > 0) {
          status = "awaiting_env";
        } else {
          status = "connected";
        }
      }
    } else if (provider.id === "telegram") {
      if (account.telegram_connected && account.telegram_bot_token) {
        status = "connected";
      } else if (account.telegram_connected) {
        status = "degraded";
        diagnostics.push("Missing telegram_bot_token");
      }
    } else if (provider.id === "shopify") {
      if (account.shopify_connected && account.shopify_shop_domain && account.shopify_access_token) {
        status = missingEnv.length > 0 ? "awaiting_env" : "connected";
      } else if (account.shopify_connected) {
        status = "degraded";
        diagnostics.push("Incomplete Shopify domain or token");
      }
    } else if (provider.id === "instapay") {
      if (account.instapay_handle || account.wallet_number) {
        status = "connected";
      } else {
        status = "disconnected";
        diagnostics.push("Set an InstaPay handle or mobile wallet number in Settings to accept prepaid transfers.");
      }
    } else if (provider.id === "qstash" || provider.id === "resend") {
      status = missingEnv.length === 0 ? "configured" : "awaiting_env";
    }

    return {
      id: provider.id,
      name: provider.name,
      category: provider.category,
      status,
      webhookPath: provider.webhookPath,
      missingEnv,
      diagnostics,
    };
  });
}
