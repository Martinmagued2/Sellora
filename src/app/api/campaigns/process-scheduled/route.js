import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import crypto from "crypto";
import { verifyAdmin } from "@/lib/admin-auth";

// Service role client (lazy-initialized)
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

function safeEqual(a, b) {
  if (!a || !b) return false;
  const ba = Buffer.from(String(a), "utf8");
  const bb = Buffer.from(String(b), "utf8");
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

/**
 * POST /api/campaigns/process-scheduled
 * Cron-ready endpoint that processes all scheduled campaigns whose scheduled_at has passed.
 * Accepts Vercel Cron's Authorization: Bearer <CRON_SECRET>, x-cron-secret, or admin auth.
 */
export async function POST(req) {
  try {
    // ── Authentication: cron secret (Bearer or header) or admin ──
    const authHeader = req.headers.get("authorization") || "";
    const bearerSecret = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
    const cronSecretHeader = req.headers.get("x-cron-secret") || "";
    const expectedSecret = process.env.CRON_SECRET || "";
    const hasCronSecret =
      Boolean(expectedSecret) &&
      (safeEqual(bearerSecret, expectedSecret) || safeEqual(cronSecretHeader, expectedSecret));

    let isAuthenticated = false;

    if (hasCronSecret) {
      isAuthenticated = true;
    } else {
      const adminCheck = await verifyAdmin(req);
      if (adminCheck.isAdmin) {
        isAuthenticated = true;
      }
    }

    if (!isAuthenticated) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const supabase = getSupabase();

    // Find all scheduled campaigns where scheduled_at <= now
    const now = new Date().toISOString();
    const { data: scheduledCampaigns, error: fetchError } = await supabase
      .from("campaigns")
      .select("id, account_id")
      .eq("status", "scheduled")
      .lte("scheduled_at", now);

    if (fetchError) {
      console.error("Failed to fetch scheduled campaigns:", fetchError);
      return NextResponse.json({ error: "Failed to fetch scheduled campaigns" }, { status: 500 });
    }

    if (!scheduledCampaigns || scheduledCampaigns.length === 0) {
      return NextResponse.json({ success: true, processed: 0, message: "No scheduled campaigns to process" });
    }

    // Trigger each campaign's send (fix operator precedence on baseUrl)
    let processedCount = 0;
    const baseUrl = (
      process.env.NEXT_PUBLIC_APP_URL ||
      (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : "https://www.sellorachat.com")
    ).replace(/\/$/, "");

    for (const campaign of scheduledCampaigns) {
      try {
        const sendHeaders = { "Content-Type": "application/json" };
        if (process.env.CRON_SECRET) {
          sendHeaders["Authorization"] = `Bearer ${process.env.CRON_SECRET}`;
        }
        const sendRes = await fetch(`${baseUrl}/api/campaigns/send`, {
          method: "POST",
          headers: sendHeaders,
          body: JSON.stringify({ campaignId: campaign.id, accountId: campaign.account_id }),
        });

        if (sendRes.ok) {
          processedCount++;
        } else {
          console.error(`Failed to send campaign ${campaign.id}:`, await sendRes.text());
        }
      } catch (err) {
        console.error(`Error processing campaign ${campaign.id}:`, err.message);
      }
    }

    return NextResponse.json({
      success: true,
      processed: processedCount,
      total: scheduledCampaigns.length,
    });
  } catch (error) {
    console.error("Process scheduled campaigns error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

// Vercel Cron invokes scheduled jobs via HTTP GET
export async function GET(req) {
  return POST(req);
}
