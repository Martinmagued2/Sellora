import { createClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";
import { NextResponse } from "next/server";
import { cookies } from "next/headers";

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

/**
 * GET /api/shipping/track - Track a shipment by tracking number
 * Query params: tracking_number, carrier_code
 */
export async function GET(req) {
  try {
    const cookieStore = await cookies();
    const supabaseAuth = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
      { cookies: { getAll() { return cookieStore.getAll(); } } }
    );

    const { data: { user }, error: authError } = await supabaseAuth.auth.getUser();
    if (authError || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const trackingNumber = searchParams.get("tracking_number");
    const carrierCode = searchParams.get("carrier_code");

    if (!trackingNumber) {
      return NextResponse.json({ error: "tracking_number is required" }, { status: 400 });
    }

    const supabase = getSupabase();

    // Check if AfterShip API key is configured
    const { data: account } = await supabase
      .from("accounts")
      .select("aftership_api_key")
      .eq("id", user.id)
      .single();

    const apiKey = account?.aftership_api_key;
    if (!apiKey) {
      return NextResponse.json(
        {
          success: false,
          configured: false,
          error: "Configure your AfterShip API key in Shipping Settings to enable live carrier tracking.",
        },
        { status: 400 }
      );
    }

    const url = carrierCode
      ? `https://api.aftership.com/v4/trackings/${encodeURIComponent(carrierCode)}/${encodeURIComponent(trackingNumber)}`
      : `https://api.aftership.com/v4/trackings/${encodeURIComponent(trackingNumber)}`;

    const response = await fetch(url, {
      headers: {
        "aftership-api-key": apiKey,
        "Content-Type": "application/json",
      },
    });

    const data = await response.json();

    if (data.meta?.code === 200 && data.data?.tracking) {
      const tracking = data.data.tracking;
      return NextResponse.json({
        success: true,
        tracking: {
          tracking_number: tracking.tracking_number || trackingNumber,
          carrier: tracking.title || tracking.slug,
          carrier_code: tracking.slug || carrierCode,
          status: mapAfterShipStatus(tracking.tag),
          checkpoints: (tracking.checkpoints || []).map((cp) => ({
            location: cp.location || "",
            message: cp.message || "",
            tag: mapAfterShipStatus(cp.tag),
            checkpoint_time: cp.checkpoint_time || cp.created_at,
          })),
          estimated_delivery: tracking.expected_delivery || null,
          last_checked_at: new Date().toISOString(),
        },
      });
    }

    return NextResponse.json(
      {
        success: false,
        error: data.meta?.message || "Carrier tracking not found on AfterShip.",
      },
      { status: 404 }
    );
  } catch (error) {
    console.error("Shipping track GET error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

/**
 * POST /api/shipping/track - Add a new tracking number
 * Body: { order_id, tracking_number, carrier, carrier_code, title }
 */
export async function POST(req) {
  try {
    const cookieStore = await cookies();
    const supabaseAuth = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
      { cookies: { getAll() { return cookieStore.getAll(); } } }
    );

    const { data: { user }, error: authError } = await supabaseAuth.auth.getUser();
    if (authError || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json();
    const { order_id, tracking_number, carrier, carrier_code, title } = body;

    if (!tracking_number || !tracking_number.trim()) {
      return NextResponse.json({ error: "Tracking number is required" }, { status: 400 });
    }

    const supabase = getSupabase();

    // Get tracking info from AfterShip if configured; otherwise save honestly as pending
    let trackingData = {
      status: "pending",
      checkpoints: [],
      estimated_delivery: null,
    };

    const { data: account } = await supabase
      .from("accounts")
      .select("aftership_api_key")
      .eq("id", user.id)
      .single();

    const apiKey = account?.aftership_api_key;
    let syncedWithCarrier = false;

    if (apiKey) {
      try {
        const registerRes = await fetch("https://api.aftership.com/v4/trackings", {
          method: "POST",
          headers: {
            "aftership-api-key": apiKey,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            tracking: {
              tracking_number: tracking_number.trim(),
              slug: carrier_code || "aramex",
              title: title || undefined,
            },
          }),
        });

        const registerData = await registerRes.json();

        if (registerData.meta?.code === 201 && registerData.data?.tracking) {
          const t = registerData.data.tracking;
          trackingData = {
            status: mapAfterShipStatus(t.tag),
            checkpoints: (t.checkpoints || []).map((cp) => ({
              location: cp.location || "",
              message: cp.message || "",
              tag: mapAfterShipStatus(cp.tag),
              checkpoint_time: cp.checkpoint_time || cp.created_at,
            })),
            estimated_delivery: t.expected_delivery || null,
          };
          syncedWithCarrier = true;
        }
      } catch (err) {
        console.error("AfterShip register error:", err.message);
      }
    }

    // Get order_number for display (scoped to user's account)
    let orderDisplay = null;
    if (order_id) {
      const { data: order } = await supabase
        .from("orders")
        .select("order_number")
        .eq("id", order_id)
        .eq("account_id", user.id)
        .maybeSingle();
      orderDisplay = order?.order_number || null;
    }

    // Save to database
    const { data, error } = await supabase
      .from("shipment_trackings")
      .insert({
        account_id: user.id,
        order_id: order_id || null,
        tracking_number: tracking_number.trim(),
        carrier: carrier || "Unknown",
        carrier_code: carrier_code || "aramex",
        status: trackingData.status,
        title: title || orderDisplay || null,
        checkpoints: trackingData.checkpoints,
        estimated_delivery: trackingData.estimated_delivery,
        last_checked_at: syncedWithCarrier ? new Date().toISOString() : null,
        auto_track: true,
      })
      .select()
      .single();

    if (error) {
      return NextResponse.json({ error: "Failed to save tracking: " + error.message }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      tracking: data,
      configured: Boolean(apiKey),
      syncedWithCarrier,
    });
  } catch (error) {
    console.error("Shipping track POST error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

/**
 * PATCH /api/shipping/track - Refresh tracking data for a specific tracking record
 * Body: { id } - the tracking record ID to refresh
 */
export async function PATCH(req) {
  try {
    const cookieStore = await cookies();
    const supabaseAuth = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
      { cookies: { getAll() { return cookieStore.getAll(); } } }
    );

    const { data: { user }, error: authError } = await supabaseAuth.auth.getUser();
    if (authError || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json();
    const { id } = body;

    if (!id) {
      return NextResponse.json({ error: "Tracking record ID is required" }, { status: 400 });
    }

    const supabase = getSupabase();

    // Fetch the existing record
    const { data: existing, error: fetchError } = await supabase
      .from("shipment_trackings")
      .select("*")
      .eq("id", id)
      .eq("account_id", user.id)
      .single();

    if (fetchError || !existing) {
      return NextResponse.json({ error: "Tracking record not found" }, { status: 404 });
    }

    // Check if AfterShip API key is configured
    const { data: account } = await supabase
      .from("accounts")
      .select("aftership_api_key")
      .eq("id", user.id)
      .single();

    const apiKey = account?.aftership_api_key;
    if (!apiKey) {
      return NextResponse.json(
        {
          success: false,
          configured: false,
          error: "Configure your AfterShip API key in Shipping Settings to refresh live carrier tracking.",
        },
        { status: 400 }
      );
    }

    let updatedData = null;
    try {
      const url = existing.carrier_code
        ? `https://api.aftership.com/v4/trackings/${encodeURIComponent(existing.carrier_code)}/${encodeURIComponent(existing.tracking_number)}`
        : `https://api.aftership.com/v4/trackings/${encodeURIComponent(existing.tracking_number)}`;

      const response = await fetch(url, {
        headers: {
          "aftership-api-key": apiKey,
          "Content-Type": "application/json",
        },
      });

      const data = await response.json();

      if (data.meta?.code === 200 && data.data?.tracking) {
        const tracking = data.data.tracking;
        updatedData = {
          status: mapAfterShipStatus(tracking.tag),
          checkpoints: (tracking.checkpoints || []).map((cp) => ({
            location: cp.location || "",
            message: cp.message || "",
            tag: mapAfterShipStatus(cp.tag),
            checkpoint_time: cp.checkpoint_time || cp.created_at,
          })),
          estimated_delivery: tracking.expected_delivery || null,
          last_checked_at: new Date().toISOString(),
        };
      } else {
        return NextResponse.json(
          { success: false, error: data.meta?.message || "Unable to refresh tracking from AfterShip." },
          { status: 502 }
        );
      }
    } catch (err) {
      console.error("AfterShip refresh error:", err.message);
      return NextResponse.json({ success: false, error: "Failed to contact AfterShip API." }, { status: 502 });
    }

    // Update the database
    const { data, error } = await supabase
      .from("shipment_trackings")
      .update(updatedData)
      .eq("id", id)
      .eq("account_id", user.id)
      .select()
      .single();

    if (error) {
      return NextResponse.json({ error: "Failed to update tracking: " + error.message }, { status: 500 });
    }

    return NextResponse.json({ success: true, tracking: data });
  } catch (error) {
    console.error("Shipping track PATCH error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

/**
 * DELETE /api/shipping/track - Delete a tracking record
 * Body: { id }
 */
export async function DELETE(req) {
  try {
    const cookieStore = await cookies();
    const supabaseAuth = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
      { cookies: { getAll() { return cookieStore.getAll(); } } }
    );

    const { data: { user }, error: authError } = await supabaseAuth.auth.getUser();
    if (authError || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");

    if (!id) {
      return NextResponse.json({ error: "Tracking record ID is required" }, { status: 400 });
    }

    const supabase = getSupabase();
    const { error } = await supabase
      .from("shipment_trackings")
      .delete()
      .eq("id", id)
      .eq("account_id", user.id);

    if (error) {
      return NextResponse.json({ error: "Failed to delete tracking: " + error.message }, { status: 500 });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Shipping track DELETE error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

// Map AfterShip tag to our status
function mapAfterShipStatus(tag) {
  if (!tag) return "pending";
  const normalized = tag.toLowerCase().replace(/[\s-]/g, "_");
  const mapping = {
    pending: "pending",
    info_received: "info_received",
    intransit: "in_transit",
    in_transit: "in_transit",
    outfordelivery: "out_for_delivery",
    out_for_delivery: "out_for_delivery",
    delivered: "delivered",
    failed_attempt: "failed_attempt",
    exception: "exception",
    expired: "expired",
  };
  return mapping[normalized] || "pending";
}
