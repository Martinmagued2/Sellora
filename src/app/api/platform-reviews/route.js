/**
 * Platform Reviews API (Verified Merchant-to-Sellora Reviews)
 *
 * GET    /api/platform-reviews          — Public: returns approved merchant reviews + summary stats.
 * GET    /api/platform-reviews?mine=1   — Authenticated: also returns the caller's own submitted review.
 * GET    /api/platform-reviews?all=1    — Admin: returns all reviews (pending, approved, rejected).
 * POST   /api/platform-reviews          — Authenticated merchant: submit or update own business review (status='pending').
 * PATCH  /api/platform-reviews          — Admin: approve or reject a review.
 * DELETE /api/platform-reviews?id=...   — Admin or review owner: delete a review.
 */

import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getAuthUser } from "@/lib/auth-helper";
import { resolveEffectiveAccount } from "@/lib/team-auth";
import { verifyAdmin } from "@/lib/admin-auth";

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

export async function GET(req) {
  try {
    const db = getAdmin();
    const { searchParams } = new URL(req.url);
    const includeMine = searchParams.get("mine") === "1";
    const includeAll = searchParams.get("all") === "1";

    if (includeAll) {
      const adminCheck = await verifyAdmin(req);
      if (!adminCheck.isAdmin) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
      const { data, error } = await db
        .from("platform_reviews")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(200);
      if (error) {
        return NextResponse.json({ error: "Failed to fetch reviews" }, { status: 500 });
      }
      return NextResponse.json({ reviews: data || [] });
    }

    const { data: approved, error } = await db
      .from("platform_reviews")
      .select("id, author_name, author_role, store_name, rating, review_text, approved_at, created_at")
      .eq("status", "approved")
      .order("approved_at", { ascending: false })
      .limit(50);

    // Gracefully handle pre-migration environments where table doesn't exist yet
    if (error) {
      if (error.code === "42P01" || error.message?.includes("relation")) {
        return NextResponse.json({ reviews: [], count: 0, averageRating: null });
      }
      console.error("[PLATFORM-REVIEWS GET]", error.message);
      return NextResponse.json({ error: "Failed to load reviews" }, { status: 500 });
    }

    const list = approved || [];
    const count = list.length;
    const averageRating =
      count > 0
        ? Number((list.reduce((sum, r) => sum + Number(r.rating || 0), 0) / count).toFixed(1))
        : null;

    const response = { reviews: list, count, averageRating };

    if (includeMine) {
      const user = await getAuthUser(req);
      if (user) {
        const { effectiveAccountId } = await resolveEffectiveAccount(user);
        const acctId = effectiveAccountId || user.id;
        const [{ data: myReview }, { data: acct }] = await Promise.all([
          db
            .from("platform_reviews")
            .select("id, author_name, author_role, store_name, rating, review_text, status, created_at, updated_at")
            .eq("account_id", acctId)
            .maybeSingle(),
          db
            .from("accounts")
            .select("business_name")
            .eq("id", acctId)
            .maybeSingle(),
        ]);
        response.myReview = myReview || null;
        response.businessName = acct?.business_name || "";
      }
    }

    return NextResponse.json(response);
  } catch (err) {
    console.error("[PLATFORM-REVIEWS GET] fatal:", err.message);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}

export async function POST(req) {
  try {
    const user = await getAuthUser(req);
    if (!user) {
      return NextResponse.json(
        { error: "Please sign in to your Sellora merchant account to submit a review." },
        { status: 401 }
      );
    }

    const { effectiveAccountId } = await resolveEffectiveAccount(user);
    const acctId = effectiveAccountId || user.id;

    const body = await req.json().catch(() => null);
    if (!body) {
      return NextResponse.json({ error: "Invalid request payload" }, { status: 400 });
    }

    const rating = Number(body.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      return NextResponse.json({ error: "Rating must be a whole number between 1 and 5." }, { status: 400 });
    }

    const authorName = String(body.author_name || body.name || "").trim().slice(0, 100);
    const authorRole = String(body.author_role || body.role || "").trim().slice(0, 100);
    const storeName = String(body.store_name || body.storeName || "").trim().slice(0, 120);
    const reviewText = String(body.review_text || body.reviewText || "").trim().slice(0, 1200);

    if (authorName.length < 2) {
      return NextResponse.json({ error: "Please enter your name (at least 2 characters)." }, { status: 400 });
    }
    if (storeName.length < 2) {
      return NextResponse.json({ error: "Please enter your business or store name." }, { status: 400 });
    }
    if (reviewText.length < 15) {
      return NextResponse.json({ error: "Please write at least 15 characters describing your experience." }, { status: 400 });
    }

    const db = getAdmin();
    const now = new Date().toISOString();

    const { data, error } = await db
      .from("platform_reviews")
      .upsert(
        {
          account_id: acctId,
          author_name: authorName,
          author_role: authorRole || null,
          store_name: storeName,
          rating,
          review_text: reviewText,
          status: "pending",
          approved_at: null,
          updated_at: now,
        },
        { onConflict: "account_id" }
      )
      .select("id, author_name, author_role, store_name, rating, review_text, status, created_at, updated_at")
      .single();

    if (error) {
      console.error("[PLATFORM-REVIEWS POST]", error.message);
      return NextResponse.json({ error: "Failed to save your review. Please try again." }, { status: 500 });
    }

    return NextResponse.json({ success: true, review: data }, { status: 201 });
  } catch (err) {
    console.error("[PLATFORM-REVIEWS POST] fatal:", err.message);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}

export async function PATCH(req) {
  try {
    const adminCheck = await verifyAdmin(req);
    if (!adminCheck.isAdmin) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const body = await req.json().catch(() => null);
    const { id, status } = body || {};
    if (!id || !["approved", "rejected", "pending"].includes(status)) {
      return NextResponse.json({ error: "Valid id and status (approved|rejected|pending) required" }, { status: 400 });
    }

    const db = getAdmin();
    const now = new Date().toISOString();
    const { data, error } = await db
      .from("platform_reviews")
      .update({
        status,
        approved_at: status === "approved" ? now : null,
        updated_at: now,
      })
      .eq("id", id)
      .select("*")
      .single();

    if (error || !data) {
      return NextResponse.json({ error: "Review not found" }, { status: 404 });
    }

    return NextResponse.json({ success: true, review: data });
  } catch (err) {
    console.error("[PLATFORM-REVIEWS PATCH]", err.message);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}

export async function DELETE(req) {
  try {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");
    if (!id) {
      return NextResponse.json({ error: "id is required" }, { status: 400 });
    }

    const db = getAdmin();
    const adminCheck = await verifyAdmin(req);
    if (adminCheck.isAdmin) {
      await db.from("platform_reviews").delete().eq("id", id);
      return NextResponse.json({ success: true });
    }

    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const { effectiveAccountId } = await resolveEffectiveAccount(user);
    const acctId = effectiveAccountId || user.id;

    const { error } = await db
      .from("platform_reviews")
      .delete()
      .eq("id", id)
      .eq("account_id", acctId);

    if (error) {
      return NextResponse.json({ error: "Failed to delete review" }, { status: 500 });
    }
    return NextResponse.json({ success: true });
  } catch (err) {
    console.error("[PLATFORM-REVIEWS DELETE]", err.message);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}
