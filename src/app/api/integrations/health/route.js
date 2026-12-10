import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { createClient as createServerClient } from "@/lib/supabase/server";
import { resolveEffectiveAccount } from "@/lib/team-auth";
import { evaluateIntegrationsHealth } from "@/lib/integrations/registry";

let _admin = null;
function getAdmin() {
  if (!_admin) {
    _admin = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.SUPABASE_SERVICE_ROLE_KEY
    );
  }
  return _admin;
}

/**
 * GET /api/integrations/health
 * Returns verified health & credential diagnostics for all workspace integrations.
 */
export async function GET() {
  try {
    const supabase = await createServerClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { effectiveAccountId } = await resolveEffectiveAccount(user);
    const acctId = effectiveAccountId || user.id;

    const db = getAdmin();
    const [{ data: account }, { count: failedCount }, { count: dlqCount }] = await Promise.all([
      db
        .from("accounts")
        .select(`
          whatsapp_connected, whatsapp_phone_number_id, whatsapp_access_token,
          instagram_connected, instagram_page_id, instagram_access_token,
          facebook_connected, facebook_page_id, facebook_access_token,
          telegram_connected, telegram_bot_token,
          shopify_connected, shopify_shop_domain, shopify_access_token,
          instapay_handle, wallet_number
        `)
        .eq("id", acctId)
        .maybeSingle(),
      db
        .from("webhook_events")
        .select("id", { count: "exact", head: true })
        .eq("account_id", acctId)
        .eq("status", "failed"),
      db
        .from("webhook_events")
        .select("id", { count: "exact", head: true })
        .eq("account_id", acctId)
        .eq("status", "dead_letter"),
    ]);

    const integrations = evaluateIntegrationsHealth(account || {});
    return NextResponse.json({
      success: true,
      integrations,
      recovery: {
        failedEvents: failedCount || 0,
        deadLetterEvents: dlqCount || 0,
      },
    });
  } catch (err) {
    console.error("[INTEGRATIONS-HEALTH] Error:", err.message);
    return NextResponse.json({ error: "Failed to check integration health" }, { status: 500 });
  }
}
