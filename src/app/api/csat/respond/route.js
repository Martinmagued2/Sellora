/** POST /api/csat/respond — public endpoint called when customer submits a CSAT rating */
import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { checkRateLimit, createRateLimitKey, rateLimitResponse } from "@/lib/rate-limit";

let _adminClient = null;
function getAdminClient() {
  if (!_adminClient) {
    _adminClient = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.SUPABASE_SERVICE_ROLE_KEY
    );
  }
  return _adminClient;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(req) {
  try {
    const rl = await checkRateLimit(`csat:${createRateLimitKey(req)}`, "api");
    if (rl.limited) return rateLimitResponse(rl.resetAt);

    const body = await req.json();
    const { surveyId, rating, feedback } = body || {};

    if (!surveyId || typeof surveyId !== "string" || !UUID_REGEX.test(surveyId)) {
      return NextResponse.json({ error: "Valid surveyId is required" }, { status: 400 });
    }

    const numericRating = Number(rating);
    if (!Number.isInteger(numericRating) || numericRating < 1 || numericRating > 5) {
      return NextResponse.json({ error: "Rating must be an integer between 1 and 5" }, { status: 400 });
    }

    const sanitizedFeedback =
      typeof feedback === "string" && feedback.trim().length > 0
        ? feedback.trim().slice(0, 1000)
        : undefined;

    const updatePayload = {
      rating: numericRating,
      responded_at: new Date().toISOString(),
    };
    if (sanitizedFeedback !== undefined) {
      updatePayload.feedback = sanitizedFeedback;
    }

    const admin = getAdminClient();
    // Only allow recording a response once (prevents unauthenticated overwrites)
    const { data, error } = await admin
      .from("csat_surveys")
      .update(updatePayload)
      .eq("id", surveyId)
      .is("responded_at", null)
      .select("id")
      .maybeSingle();

    if (error) {
      console.error("[CSAT Respond] Update error:", error.message);
      return NextResponse.json({ error: "Unable to record survey response" }, { status: 500 });
    }

    if (!data) {
      return NextResponse.json(
        { error: "Survey not found or already submitted" },
        { status: 404 }
      );
    }

    // Never leak internal survey row fields (account_id, customer_id, conversation_id, etc.)
    return NextResponse.json({ success: true });
  } catch {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }
}
