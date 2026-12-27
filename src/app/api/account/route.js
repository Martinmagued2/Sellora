import { NextResponse } from "next/server";
import { getServiceRoleClient, getAuthUser } from "@/lib/auth-helper";
import { invalidateMerchantContext } from "@/lib/ai/context";
import { encryptToken, isEncrypted } from "@/lib/token-encryption";

/**
 * PATCH /api/account
 *
 * Updates the authenticated user's account profile & Business Owner Control Center settings.
 * Uses the service role key to bypass RLS policies.
 * Only allows updating safe profile & commerce control fields.
 */
const ALLOWED_FIELDS = new Set([
  "business_name",
  "business_description",
  "industry",
  "phone",
  "country",
  "currency",
  "ai_enabled",
  "ai_personality",
  "ai_dialect",
  "ai_confidence_threshold",
  "business_hours",
  "after_hours_auto_pilot",
  "timezone",
  "instapay_handle",
  "wallet_number",
  "wallet_provider",
  "settings",
  "notify_escalations",
  "instagram_url",
  "facebook_url",
  "website_url",
  "auto_greeting",
  "auto_greeting_message",
  "greeting_per_channel",
  "instagram_greeting",
  "facebook_greeting",
  "whatsapp_greeting",
  "greeting_delay_seconds",
  "auto_follow_up_enabled",
  "abandoned_cart_enabled",
  "abandoned_cart_hours",
  "abandoned_cart_auto_reminder",
  "abandoned_cart_reminder_hours",
  "abandoned_cart_auto_second_reminder",
  "abandoned_cart_second_reminder_hours",
  "abandoned_cart_discount_percent",
  "notification_prefs",
  "logo_url",
]);

const SENSITIVE_ACCOUNT_KEYS = [
  "instagram_access_token",
  "facebook_access_token",
  "whatsapp_access_token",
  "telegram_bot_token",
  "shopify_access_token",
  "totp_secret",
  "totp_backup_codes",
  "webhook_secret",
];

function stripSensitiveAccountFields(account) {
  if (!account || typeof account !== "object") return account;
  const safe = { ...account };
  for (const key of SENSITIVE_ACCOUNT_KEYS) {
    if (key in safe) {
      delete safe[key];
    }
  }
  // Never leak raw Meta CAPI access token back to the client
  if (safe.settings && typeof safe.settings === "object" && safe.settings.meta_capi_token) {
    safe.settings = {
      ...safe.settings,
      meta_capi_token_configured: true,
    };
    delete safe.settings.meta_capi_token;
  }
  return safe;
}

export async function PATCH(request) {
  try {
    const user = await getAuthUser(request);
    if (!user) {
      return NextResponse.json(
        { error: "Not authenticated — please log in again" },
        { status: 401 }
      );
    }

    const body = await request.json();

    // Filter to only allowed fields
    const updates = {};
    for (const [key, value] of Object.entries(body)) {
      if (ALLOWED_FIELDS.has(key)) {
        updates[key] = value;
      }
    }

    if (Object.keys(updates).length === 0) {
      return NextResponse.json(
        { error: "No valid fields to update" },
        { status: 400 }
      );
    }

    const supabase = getServiceRoleClient();

    // Preserve & encrypt `settings.meta_capi_token` safely server-side
    if (updates.settings && typeof updates.settings === "object") {
      const incomingSettings = { ...updates.settings };
      delete incomingSettings.meta_capi_token_configured;

      if (typeof incomingSettings.meta_capi_token === "string") {
        const trimmed = incomingSettings.meta_capi_token.trim();
        if (trimmed) {
          incomingSettings.meta_capi_token = isEncrypted(trimmed) ? trimmed : encryptToken(trimmed);
        } else {
          // Empty string preserves existing token unless explicitly cleared via clear_meta_capi_token
          delete incomingSettings.meta_capi_token;
        }
      }

      if (!incomingSettings.meta_capi_token && !incomingSettings.clear_meta_capi_token) {
        const { data: existingAcc } = await supabase
          .from("accounts")
          .select("settings")
          .eq("id", user.id)
          .maybeSingle();
        if (existingAcc?.settings?.meta_capi_token) {
          incomingSettings.meta_capi_token = existingAcc.settings.meta_capi_token;
        }
      }
      delete incomingSettings.clear_meta_capi_token;
      updates.settings = incomingSettings;
    }

    const { error: updateError } = await supabase
      .from("accounts")
      .update(updates)
      .eq("id", user.id);

    if (updateError) {
      console.error("[Account API] Update failed:", updateError.message);
      return NextResponse.json(
        { error: "Failed to save: " + updateError.message },
        { status: 500 }
      );
    }

    // Immediately invalidate AI shared business context cache so changes take effect right away
    invalidateMerchantContext(user.id);

    return NextResponse.json({ success: true });
  } catch (err) {
    console.error("[Account API] PATCH exception:", err);
    return NextResponse.json(
      { error: "Failed to save changes: " + (err.message || "Unknown error") },
      { status: 500 }
    );
  }
}

/**
 * GET /api/account
 *
 * Fetches the authenticated user's account profile.
 * Uses the service role key to bypass RLS policies.
 */
export async function GET(request) {
  try {
    const user = await getAuthUser(request);
    if (!user) {
      return NextResponse.json(
        { error: "Not authenticated" },
        { status: 401 }
      );
    }

    const supabase = getServiceRoleClient();
    const { data, error } = await supabase
      .from("accounts")
      .select("*")
      .eq("id", user.id)
      .single();

    if (error) {
      console.error("[Account API] GET failed:", error.message);
      return NextResponse.json(
        { error: "Failed to fetch account" },
        { status: 500 }
      );
    }

    return NextResponse.json({ account: stripSensitiveAccountFields(data) });
  } catch (err) {
    console.error("[Account API] GET exception:", err);
    return NextResponse.json(
      { error: "Failed to fetch account" },
      { status: 500 }
    );
  }
}
