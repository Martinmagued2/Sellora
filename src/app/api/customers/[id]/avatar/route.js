import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createClient as createSupabaseAdmin } from "@supabase/supabase-js";
import { resolveEffectiveAccount } from "@/lib/team-auth";
import { decryptToken } from "@/lib/token-encryption";
import { getUserProfile } from "@/lib/channels/meta";

let _admin = null;
function getAdminClient() {
  if (!_admin) {
    _admin = createSupabaseAdmin(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.SUPABASE_SERVICE_ROLE_KEY
    );
  }
  return _admin;
}

async function fetchImageBytes(url) {
  if (!url || typeof url !== "string" || !url.startsWith("https://")) return null;
  try {
    const res = await fetch(url, {
      redirect: "follow",
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; SelloraAvatarProxy/1.0)",
        Accept: "image/*,*/*;q=0.8",
      },
    });
    if (!res.ok) return null;
    const contentType = res.headers.get("content-type") || "";
    if (!contentType.startsWith("image/")) return null;
    const buffer = await res.arrayBuffer();
    if (!buffer || buffer.byteLength === 0 || buffer.byteLength > 5 * 1024 * 1024) {
      return null;
    }
    return { buffer, contentType };
  } catch {
    return null;
  }
}

/**
 * GET /api/customers/[id]/avatar
 *
 * Authenticated, tenant-isolated avatar proxy for customer profile pictures.
 * - Solves Meta CDN URL expiration (Instagram & Facebook profile_pic URLs expire in 24-72h)
 * - Solves Meta CDN Cross-Origin-Resource-Policy / Referer blocking in browsers
 * - Automatically refreshes expired or missing IG/FB profile pictures via Meta Graph API
 *   and persists the fresh URL back to `customers.profile_pic_url`.
 */
export async function GET(request, context) {
  try {
    const { id: customerId } = await context.params;
    if (!customerId) {
      return new NextResponse(null, { status: 400 });
    }

    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return new NextResponse(null, { status: 401 });
    }

    const { effectiveAccountId } = await resolveEffectiveAccount(user);
    if (!effectiveAccountId) {
      return new NextResponse(null, { status: 403 });
    }

    const admin = getAdminClient();
    const { data: customer } = await admin
      .from("customers")
      .select("id, account_id, platform_id, channel, platform, profile_pic_url")
      .eq("id", customerId)
      .eq("account_id", effectiveAccountId)
      .maybeSingle();

    if (!customer) {
      return new NextResponse(null, { status: 404 });
    }

    // 1. Try existing stored profile_pic_url first
    if (customer.profile_pic_url) {
      const cached = await fetchImageBytes(customer.profile_pic_url);
      if (cached) {
        return new NextResponse(cached.buffer, {
          status: 200,
          headers: {
            "Content-Type": cached.contentType,
            "Cache-Control": "private, max-age=3600",
          },
        });
      }
    }

    // 2. For Instagram & Facebook customers, refresh from Meta Graph API if missing or expired
    const ch = (customer.channel || customer.platform || "").toLowerCase();
    if ((ch === "instagram" || ch === "facebook") && customer.platform_id) {
      const { data: account } = await admin
        .from("accounts")
        .select("instagram_access_token, facebook_access_token")
        .eq("id", effectiveAccountId)
        .maybeSingle();

      const rawToken =
        ch === "instagram"
          ? account?.instagram_access_token || account?.facebook_access_token
          : account?.facebook_access_token;

      if (rawToken) {
        const accessToken = decryptToken(rawToken);
        const profile = await getUserProfile({
          userId: customer.platform_id,
          accessToken,
          channel: ch,
        });

        if (profile?.profile_pic) {
          // Persist refreshed URL (and name if missing) asynchronously-safe
          const updates = { profile_pic_url: profile.profile_pic };
          await admin
            .from("customers")
            .update(updates)
            .eq("id", customer.id)
            .eq("account_id", effectiveAccountId);

          const refreshed = await fetchImageBytes(profile.profile_pic);
          if (refreshed) {
            return new NextResponse(refreshed.buffer, {
              status: 200,
              headers: {
                "Content-Type": refreshed.contentType,
                "Cache-Control": "private, max-age=3600",
              },
            });
          }
        }
      }
    }

    return new NextResponse(null, {
      status: 404,
      headers: { "Cache-Control": "private, max-age=300" },
    });
  } catch (err) {
    console.warn("[CUSTOMER-AVATAR] Proxy error:", err.message);
    return new NextResponse(null, { status: 404 });
  }
}
