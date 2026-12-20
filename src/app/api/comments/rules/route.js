/**
 * GET / POST / DELETE /api/comments/rules
 *
 * Manages per-merchant `comment_automation_rules`.
 * - GET: owner, admin, agent (strictly scoped to effectiveAccountId)
 * - POST / DELETE: STRICTLY owner or admin ONLY (`agent` receives 403 Forbidden)
 * - Disabled by default (`enabled: false`), approval mode default (`mode: "approval"`).
 */

import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getAuthUser } from "@/lib/auth-helper";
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

export async function GET(request) {
  try {
    const user = await getAuthUser(request);
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { effectiveAccountId, role } = await resolveEffectiveAccount(user);
    if (!effectiveAccountId) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

    const { data, error } = await getSupabase()
      .from("comment_automation_rules")
      .select("*, products(id, name, price, currency)")
      .eq("account_id", effectiveAccountId)
      .order("created_at", { ascending: false });

    if (error) {
      if (error.code === "42P01") return NextResponse.json({ rules: [], role, migrationPending: true });
      return NextResponse.json({ error: "Failed to load rules" }, { status: 500 });
    }

    return NextResponse.json({
      rules: data || [],
      role,
      canManageRules: role === "owner" || role === "admin",
    });
  } catch (err) {
    console.error("[API-COMMENT-RULES] GET error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const user = await getAuthUser(request);
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { effectiveAccountId, role } = await resolveEffectiveAccount(user);
    if (!effectiveAccountId) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

    if (role !== "owner" && role !== "admin") {
      return NextResponse.json(
        { error: "Only workspace owners and admins can configure comment automation rules." },
        { status: 403 }
      );
    }

    const body = await request.json().catch(() => null);
    if (!body) return NextResponse.json({ error: "Invalid request body" }, { status: 400 });

    const channel = ["all", "instagram", "facebook"].includes(body.channel) ? body.channel : "all";
    const mode = ["approval", "auto"].includes(body.mode) ? body.mode : "approval";
    const keywords = Array.isArray(body.keywords)
      ? body.keywords.map((k) => String(k || "").trim()).filter(Boolean).slice(0, 30)
      : String(body.keywords || "")
          .split(",")
          .map((k) => k.trim())
          .filter(Boolean)
          .slice(0, 30);

    const payload = {
      account_id: effectiveAccountId,
      channel,
      enabled: Boolean(body.enabled), // Disabled by default unless explicitly enabled
      mode,
      keywords,
      external_media_id: body.external_media_id ? String(body.external_media_id).trim() : null,
      product_id: body.product_id || null,
      public_reply_enabled: body.public_reply_enabled !== false,
      public_reply_template: body.public_reply_template ? String(body.public_reply_template).trim().slice(0, 500) : null,
      private_reply_enabled: Boolean(body.private_reply_enabled),
      private_reply_template: body.private_reply_template ? String(body.private_reply_template).trim().slice(0, 500) : null,
      use_ai_reply: body.use_ai_reply !== false,
      min_classification_confidence: Math.min(1, Math.max(0.5, Number(body.min_classification_confidence ?? 0.85))),
      min_reply_confidence: Math.min(1, Math.max(0.5, Number(body.min_reply_confidence ?? 0.85))),
      escalate_complaints: true, // Always enforced
      updated_at: new Date().toISOString(),
    };

    const db = getSupabase();
    if (body.id) {
      const { data, error } = await db
        .from("comment_automation_rules")
        .update(payload)
        .eq("id", body.id)
        .eq("account_id", effectiveAccountId)
        .select("*")
        .single();
      if (error) return NextResponse.json({ error: "Failed to update rule" }, { status: 500 });
      return NextResponse.json({ success: true, rule: data });
    }

    const { data, error } = await db
      .from("comment_automation_rules")
      .insert(payload)
      .select("*")
      .single();

    if (error) return NextResponse.json({ error: "Failed to create rule" }, { status: 500 });
    return NextResponse.json({ success: true, rule: data }, { status: 201 });
  } catch (err) {
    console.error("[API-COMMENT-RULES] POST error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function DELETE(request) {
  try {
    const user = await getAuthUser(request);
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { effectiveAccountId, role } = await resolveEffectiveAccount(user);
    if (!effectiveAccountId) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

    if (role !== "owner" && role !== "admin") {
      return NextResponse.json(
        { error: "Only workspace owners and admins can delete comment automation rules." },
        { status: 403 }
      );
    }

    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");
    if (!id) return NextResponse.json({ error: "Rule id is required" }, { status: 400 });

    const { error } = await getSupabase()
      .from("comment_automation_rules")
      .delete()
      .eq("id", id)
      .eq("account_id", effectiveAccountId);

    if (error) return NextResponse.json({ error: "Failed to delete rule" }, { status: 500 });
    return NextResponse.json({ success: true });
  } catch (err) {
    console.error("[API-COMMENT-RULES] DELETE error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
