import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import crypto from "crypto";
import { resolveEffectiveAccount } from "@/lib/team-auth";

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

function isInternalCronRequest(req) {
  const expected = process.env.CRON_SECRET;
  if (!expected) return false;
  const authHeader = req.headers.get("authorization") || "";
  const provided = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
  if (!provided) return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * POST /api/segments/[id]/compute - Recompute segment customers
 */
export async function POST(req, { params }) {
  try {
    const { id } = await params;
    const supabase = getSupabase();

    let segment = null;
    let acctId = null;

    if (isInternalCronRequest(req)) {
      const { data: seg, error: segErr } = await supabase
        .from("customer_segments")
        .select("*")
        .eq("id", id)
        .single();
      if (segErr || !seg) {
        return NextResponse.json({ error: "Segment not found" }, { status: 404 });
      }
      segment = seg;
      acctId = seg.account_id;
    } else {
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

      const { effectiveAccountId } = await resolveEffectiveAccount(user);
      acctId = effectiveAccountId || user.id;

      const { data: seg, error: segErr } = await supabase
        .from("customer_segments")
        .select("*")
        .eq("id", id)
        .eq("account_id", acctId)
        .single();

      if (segErr || !seg) {
        return NextResponse.json({ error: "Segment not found" }, { status: 404 });
      }
      segment = seg;
    }

    const rules = segment.rules || { operator: "AND", conditions: [] };

    // Build query for matching customers
    let query = supabase.from("customers").select("id").eq("account_id", acctId);

    const ALLOWED_SEGMENT_FIELDS = [
      "total_spent", "total_orders", "tags", "created_at", "first_seen_at",
      "channel", "is_returning", "last_order_at", "name", "email", "phone"
    ];

    if (rules.conditions && rules.conditions.length > 0) {
      for (const condition of rules.conditions) {
        const { field, operator: condOp, value } = condition;
        if (!field || !condOp || value === undefined || value === "") continue;

        // SECURITY: Skip invalid field names
        if (!ALLOWED_SEGMENT_FIELDS.includes(field)) {
          continue;
        }

        switch (condOp) {
          case "greater_than":
            query = query.gte(field, Number(value));
            break;
          case "less_than":
            query = query.lte(field, Number(value));
            break;
          case "equals":
            if (field === "tags") {
              query = query.contains("tags", [value]);
            } else {
              query = query.eq(field, value);
            }
            break;
          case "contains":
            if (field === "tags") {
              query = query.contains("tags", [value]);
            } else {
              query = query.ilike(field, `%${value}%`);
            }
            break;
          case "within_days":
            const cutoff = new Date();
            cutoff.setDate(cutoff.getDate() - Number(value));
            query = query.gte(field, cutoff.toISOString());
            break;
          case "not_within_days":
            const cutoffBefore = new Date();
            cutoffBefore.setDate(cutoffBefore.getDate() - Number(value));
            query = query.lt(field, cutoffBefore.toISOString());
            break;
        }
      }
    }

    const { data: matchingCustomers, error: custErr } = await query;

    if (custErr) {
      return NextResponse.json({ error: "Failed to compute segment" }, { status: 500 });
    }

    const customerIds = (matchingCustomers || []).map((c) => c.id);

    // Clear old and insert new segment_customers
    await supabase.from("segment_customers").delete().eq("segment_id", id);

    if (customerIds.length > 0) {
      const inserts = customerIds.map((cid) => ({
        segment_id: id,
        customer_id: cid,
      }));
      await supabase.from("segment_customers").insert(inserts);
    }

    // Update segment with new count
    const now = new Date().toISOString();
    await supabase
      .from("customer_segments")
      .update({ customer_count: customerIds.length, last_computed_at: now })
      .eq("id", id);

    return NextResponse.json({
      success: true,
      customer_count: customerIds.length,
      last_computed_at: now,
    });
  } catch (error) {
    console.error("Segment compute error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
