import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getAuthUser } from "@/lib/auth-helper";
import { canAccessAccount } from "@/lib/team-auth";
import { encryptToken } from "@/lib/token-encryption";

// Server-side admin client (bypasses RLS)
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
 * POST /api/meta/connect
 *
 * Manually connect Instagram or Facebook by providing Page ID and Access Token.
 * This is the fallback when the OAuth flow doesn't work (e.g., New Pages
 * Experience issues, missing permissions, etc.).
 *
 * SECURITY: Requires authentication + canAccessAccount. The user must be
 * the owner or a team member of the account they're connecting to.
 *
 * Body: { accountId, platform, pageId, accessToken }
 */
export async function POST(request) {
  // Require authentication
  const user = await getAuthUser(request);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized — please sign in" }, { status: 401 });
  }

  try {
    const { accountId, platform, pageId, accessToken } = await request.json();

    if (!accountId || !platform || !pageId || !accessToken) {
      return NextResponse.json({ error: "Missing required fields: accountId, platform, pageId, accessToken" }, { status: 400 });
    }

    if (!["instagram", "facebook"].includes(platform)) {
      return NextResponse.json({ error: "Platform must be 'instagram' or 'facebook'" }, { status: 400 });
    }

    // SECURITY: Verify the user can access this account (owner or team member)
    const hasAccess = await canAccessAccount(user, accountId);
    if (!hasAccess) {
      return NextResponse.json({ error: "You do not have access to this account" }, { status: 403 });
    }

    const supabase = getSupabase();

    // Verify the account exists
    const { data: account, error: accountError } = await supabase
      .from("accounts")
      .select("id")
      .eq("id", accountId)
      .single();

    if (accountError || !account) {
      return NextResponse.json({ error: "Account not found" }, { status: 404 });
    }

    // Verify the token works by fetching page info from Meta
    const META_API_URL = "https://graph.facebook.com/v25.0";
    const verifyResponse = await fetch(
      `${META_API_URL}/${pageId}?fields=id,name&access_token=${accessToken}`,
      { method: "GET" }
    );

    const verifyData = await verifyResponse.json();

    if (verifyData.error) {
      console.warn("[META-CONNECT] Token verification failed:", verifyData.error);
      return NextResponse.json({
        error: `Meta verification failed: ${verifyData.error.message || "Invalid Page ID or Access Token"}`
      }, { status: 400 });
    }

    const pageName = verifyData.name || null;

    // ── Prevent duplicate page_id connections ──
    // Clear this page_id from any OTHER account before saving
    try {
      const pageIdColumn = platform === "facebook" ? "facebook_page_id" : "instagram_page_id";
      const { data: existingAccounts } = await supabase
        .from("accounts")
        .select("id, email, business_name")
        .eq(pageIdColumn, pageId)
        .neq("id", accountId);

      if (existingAccounts && existingAccounts.length > 0) {
        console.warn(`[META-CONNECT] Page ${pageId} is already connected to ${existingAccounts.length} other account(s). Clearing them.`);
        for (const existingAcct of existingAccounts) {
          console.log(`[META-CONNECT] Clearing ${platform} connection from: ${existingAcct.email} (${existingAcct.business_name})`);
          const clearFields =
            platform === "instagram"
              ? {
                  instagram_page_id: null,
                  instagram_access_token: null,
                  instagram_connected: false,
                }
              : {
                  facebook_page_id: null,
                  facebook_access_token: null,
                  facebook_connected: false,
                };
          await supabase
            .from("accounts")
            .update(clearFields)
            .eq("id", existingAcct.id);
        }
      }
    } catch (dupCheckErr) {
      console.warn("[META-CONNECT] Duplicate check error (non-fatal):", dupCheckErr.message);
    }

    // Update the account with the connection data
    const updates = {};

    if (platform === "instagram") {
      // Support BOTH:
      // 1. Direct Instagram Professional Account ID (Unified Login, e.g. 17841433154794588)
      // 2. Legacy Facebook Page ID with a linked instagram_business_account
      let igAccount = null;
      try {
        const directIgRes = await fetch(
          `${META_API_URL}/${encodeURIComponent(pageId)}?fields=id,username,name`,
          {
            method: "GET",
            headers: { Authorization: `Bearer ${accessToken}` },
          }
        );
        const directIgData = await directIgRes.json();
        if (directIgRes.ok && directIgData?.id && directIgData?.username) {
          igAccount = directIgData;
        }
      } catch (e) {
        console.warn("[META-CONNECT] Direct IG account lookup skipped:", e.message);
      }

      if (!igAccount?.id) {
        try {
          const igResponse = await fetch(
            `${META_API_URL}/${encodeURIComponent(pageId)}?fields=instagram_business_account{id,username}`,
            {
              method: "GET",
              headers: { Authorization: `Bearer ${accessToken}` },
            }
          );
          const igData = await igResponse.json();
          if (igData.instagram_business_account?.id) {
            igAccount = igData.instagram_business_account;
          }
        } catch (e) {
          console.warn("[META-CONNECT] Could not resolve Instagram Business Account:", e.message);
        }
      }

      if (!igAccount?.id) {
        return NextResponse.json({
          error: "Could not resolve an Instagram Professional account from the provided ID and token. Enter your Instagram Account ID or a Facebook Page ID linked to an Instagram Professional account."
        }, { status: 400 });
      }

      // Note: `/{igAccountId}/subscribed_apps` is read-only on graph.facebook.com.
      // App-level webhook fields and the account-level Webhook Subscription toggle
      // are managed in the Meta App Dashboard.
      updates.instagram_page_id = String(igAccount.id);
      updates.instagram_access_token = encryptToken(accessToken);
      updates.instagram_connected = true;
      if (igAccount.username) {
        updates.instagram_handle = `@${String(igAccount.username).replace(/^@/, "")}`;
      }
    } else if (platform === "facebook") {
      updates.facebook_page_id = pageId;
      updates.facebook_access_token = encryptToken(accessToken);
      updates.facebook_connected = true;
    }

    const { error: updateError } = await supabase
      .from("accounts")
      .update(updates)
      .eq("id", accountId);

    if (updateError) {
      console.error("[META-CONNECT] Failed to update account:", updateError);
      return NextResponse.json({ error: "Failed to save connection: " + updateError.message }, { status: 500 });
    }

    console.log(`[META-CONNECT] ${platform} connected successfully for account ${accountId} (Page: ${pageName || pageId})`);

    return NextResponse.json({
      success: true,
      platform,
      pageName,
      message: `${platform === "instagram" ? "Instagram" : "Facebook"} connected successfully!`,
    });

  } catch (err) {
    console.error("[META-CONNECT] Error:", err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
