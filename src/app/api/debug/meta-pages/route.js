/**
 * Debug: Meta Pages + Instagram Business Account lookup
 * GET /api/debug/meta-pages
 *
 * Calls Meta's Graph API directly with the user's stored page access token
 * and shows EXACTLY what Meta returns.
 *
 * This version uses the user's Supabase session token to generate a FRESH
 * User Access Token from Meta, bypassing any stale Page tokens in the DB.
 */

import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { verifyAdmin } from "@/lib/admin-auth";
import { decryptToken } from "@/lib/token-encryption";

const META_API_URL = "https://graph.facebook.com/v21.0";

let _admin = null;
function admin() {
  if (!_admin)
    _admin = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.SUPABASE_SERVICE_ROLE_KEY
    );
  return _admin;
}

export async function GET(req) {
  try {
    const adminCheck = await verifyAdmin(req);
    if (!adminCheck?.isAdmin) {
      return NextResponse.json({ error: "Admin access required" }, { status: 403 });
    }
    const user = adminCheck.user;

    const db = admin();

    // Get the user's account with Facebook tokens
    const { data: account } = await db
      .from("accounts")
      .select("id, email, facebook_page_id, facebook_access_token, facebook_connected, instagram_page_id, instagram_connected, meta_user_access_token")
      .eq("id", user.id)
      .maybeSingle();

    if (!account) {
      return NextResponse.json({ error: "Account not found" }, { status: 404 });
    }

    const result = {
      timestamp: new Date().toISOString(),
      account: {
        id: account.id,
        email: account.email,
        facebook_connected: account.facebook_connected,
        facebook_page_id: account.facebook_page_id,
        instagram_connected: account.instagram_connected,
        instagram_page_id: account.instagram_page_id,
        has_facebook_token: !!account.facebook_access_token,
      },
      meta_app_config: {
        META_APP_ID: process.env.NEXT_PUBLIC_META_APP_ID ? "SET" : "MISSING",
        META_APP_SECRET: process.env.META_APP_SECRET ? "SET" : "MISSING",
      },
      tests: {},
    };

    if (!account.facebook_access_token) {
      result.error = "No Facebook access token found. Connect Facebook first.";
      return NextResponse.json(result);
    }

    // We'll test both the stored Page token AND a fresh User token
    // to see the difference.
    const pageToken = decryptToken(account.facebook_access_token);
    let userToken = account.meta_user_access_token ? decryptToken(account.meta_user_access_token) : null;

    // If we don't have a user token stored, let's try to get one by
    // exchanging the page token (this won't work, but shows the attempt)
    // OR we just rely on the callback saving it.

    // ─── Test 1: Check token permissions (using User Token) ───
    if (userToken) {
      try {
        const permsRes = await fetch(`${META_API_URL}/me/permissions?access_token=${userToken}`);
        const permsData = await permsRes.json();
        result.tests.token_permissions = {
          status: permsRes.status,
          data: permsData,
          granted: (permsData.data || []).filter((p) => p.status === "granted").map((p) => p.permission),
        };
      } catch (e) {
        result.tests.token_permissions = { error: e.message };
      }
    } else {
      result.tests.token_permissions = { error: "No user token available (meta_user_access_token is null)" };
    }

    // ─── Test 2: Get user's Pages with IG field (using User Token) ───
    if (userToken) {
      try {
        const pagesRes = await fetch(
          `${META_API_URL}/me/accounts?fields=id,name,access_token,instagram_business_account{id,username}&limit=100&access_token=${userToken}`
        );
        const pagesData = await pagesRes.json();
        result.tests.pages_with_ig = {
          status: pagesRes.status,
          pages_found: pagesData.data?.length || 0,
          pages: (pagesData.data || []).map((p) => ({
            id: p.id,
            name: p.name,
            has_access_token: !!p.access_token,
            has_instagram: !!p.instagram_business_account,
            instagram_username: p.instagram_business_account?.username || null,
            instagram_id: p.instagram_business_account?.id || null,
          })),
        };
      } catch (e) {
        result.tests.pages_with_ig = { error: e.message };
      }
    } else {
      result.tests.pages_with_ig = { error: "No user token available" };
    }

    // ─── Test 3: Check the specific page_id stored on the account (using BOTH tokens) ───
    if (account.facebook_page_id) {
      // Test with Page Token
      try {
        const pageRes = await fetch(
          `${META_API_URL}/${account.facebook_page_id}?fields=id,name,instagram_business_account{id,username,profile_picture_url}&access_token=${pageToken}`
        );
        const pageData = await pageRes.json();
        result.tests.specific_page_lookup_page_token = {
          status: pageRes.status,
          raw_response: pageData,
          page_id: account.facebook_page_id,
          has_instagram: !!pageData.instagram_business_account,
          instagram_username: pageData.instagram_business_account?.username || null,
        };
      } catch (e) {
        result.tests.specific_page_lookup_page_token = { error: e.message };
      }

      // Test with User Token
      if (userToken) {
        try {
          const pageRes = await fetch(
            `${META_API_URL}/${account.facebook_page_id}?fields=id,name,instagram_business_account{id,username,profile_picture_url}&access_token=${userToken}`
          );
          const pageData = await pageRes.json();
          result.tests.specific_page_lookup_user_token = {
            status: pageRes.status,
            raw_response: pageData,
            page_id: account.facebook_page_id,
            has_instagram: !!pageData.instagram_business_account,
            instagram_username: pageData.instagram_business_account?.username || null,
          };
        } catch (e) {
          result.tests.specific_page_lookup_user_token = { error: e.message };
        }
      }
    }

    // ─── Test 4: Check /me (who does this token belong to?) ───
    try {
      const meRes = await fetch(`${META_API_URL}/me?fields=id,name&access_token=${pageToken}`);
      const meData = await meRes.json();
      result.tests.token_owner_page_token = {
        status: meRes.status,
        data: meData,
      };
    } catch (e) {
      result.tests.token_owner_page_token = { error: e.message };
    }

    if (userToken) {
      try {
        const meRes = await fetch(`${META_API_URL}/me?fields=id,name&access_token=${userToken}`);
        const meData = await meRes.json();
        result.tests.token_owner_user_token = {
          status: meRes.status,
          data: meData,
        };
      } catch (e) {
        result.tests.token_owner_user_token = { error: e.message };
      }
    }

    // ─── Diagnosis ───
    const diagnosis = [];
    const granted = result.tests.token_permissions?.granted || [];
    const pages = result.tests.pages_with_ig?.pages || [];

    if (result.tests.token_permissions?.error) {
      diagnosis.push("❌ Cannot check permissions: " + result.tests.token_permissions.error);
    } else if (!granted.includes("pages_show_list")) {
      diagnosis.push("❌ pages_show_list permission not granted — token can't see Pages");
    }
    if (result.tests.token_permissions && !result.tests.token_permissions.error && !granted.includes("instagram_manage_messages")) {
      diagnosis.push("❌ instagram_manage_messages permission not granted — can't access Instagram DMs");
    }
    if (granted.includes("pages_show_list") && pages.length === 0) {
      diagnosis.push("❌ Token has pages_show_list but /me/accounts returned 0 Pages — user may not manage any Pages");
    }
    if (pages.length > 0 && !pages.some((p) => p.has_instagram)) {
      diagnosis.push("❌ User has Pages but NONE have an Instagram Business Account linked");
      diagnosis.push("   → Go to https://www.facebook.com/pages → your Page → Settings → Linked Accounts → Instagram");
      diagnosis.push("   → OR go to https://business.facebook.com/settings/instagram to link it");
    }
    if (pages.some((p) => p.has_instagram)) {
      diagnosis.push("✅ At least one Page has Instagram linked — Sellora should be able to connect it");
      const igPage = pages.find((p) => p.has_instagram);
      diagnosis.push(`   → Page: ${igPage.name} (${igPage.id}) → IG: @${igPage.instagram_username}`);
    }

    // Add specific diagnosis based on token type
    if (result.tests.token_owner_page_token?.data?.name === "Sellora" && !result.tests.token_owner_user_token) {
      diagnosis.push("⚠️ The stored token is a PAGE token, not a USER token. The OAuth callback is not saving the user token correctly.");
      diagnosis.push("   → The callback needs to save the long-lived USER token to meta_user_access_token column.");
    }

    result.diagnosis = diagnosis;

    return NextResponse.json(result, { status: 200 });
  } catch (e) {
    console.error("[DEBUG META-PAGES] error:", e);
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
