import { NextResponse } from "next/server";
import crypto from "crypto";
import { getAuthUser } from "@/lib/auth-helper";

const MYSHOPIFY_DOMAIN_RE = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,60}\.myshopify\.com$/;

export async function GET(req) {
  try {
    const user = await getAuthUser(req);
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const shop = String(searchParams.get("shop") || "").trim().toLowerCase();
    if (!shop || !MYSHOPIFY_DOMAIN_RE.test(shop)) {
      return NextResponse.json(
        { error: "Invalid shop parameter — expected your-shop.myshopify.com" },
        { status: 400 }
      );
    }

    const clientId = process.env.SHOPIFY_API_KEY;
    const scopes = process.env.SHOPIFY_SCOPES || "read_products,write_products,read_orders";
    const appUrl =
      process.env.NEXT_PUBLIC_APP_URL ||
      `${req.headers.get("x-forwarded-proto") || "https"}://${req.headers.get("host")}`;
    const redirectUri = `${appUrl}/api/integrations/shopify/callback`;

    if (!clientId) {
      return NextResponse.json({ error: "SHOPIFY_API_KEY not configured" }, { status: 500 });
    }

    const state = crypto.randomBytes(16).toString("hex");

    const oauthUrl = `https://${shop}/admin/oauth/authorize?client_id=${encodeURIComponent(clientId)}&scope=${encodeURIComponent(scopes)}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(state)}`;

    const res = NextResponse.redirect(oauthUrl);
    res.headers.append("Set-Cookie", `shopify_oauth_state=${state}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600`);
    return res;
  } catch (err) {
    return NextResponse.json({ error: err.message || "Unexpected error" }, { status: 500 });
  }
}
