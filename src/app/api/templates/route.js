/**
 * GET  /api/templates            — list WhatsApp template library
 * GET  /api/templates?type=store — list pre-configured store templates + install status
 * POST /api/templates?type=store — install a store template into the merchant's workspace
 */
import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getAuthUser } from "@/lib/auth-helper";
import { resolveEffectiveAccount } from "@/lib/team-auth";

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

export async function GET(req) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { searchParams } = new URL(req.url);
    const type = searchParams.get("type");
    const admin = getAdminClient();

    if (type === "store") {
      const { effectiveAccountId } = await resolveEffectiveAccount(user);
      const acctId = effectiveAccountId || user.id;

      const [{ data: storeTemplates, error }, { data: installs }] = await Promise.all([
        admin
          .from("store_templates")
          .select("*")
          .eq("is_active", true)
          .order("sort_order", { ascending: true }),
        admin
          .from("store_template_installs")
          .select("template_id, created_at")
          .eq("account_id", acctId),
      ]);

      if (error) {
        return NextResponse.json({ error: "Failed to fetch store templates" }, { status: 500 });
      }

      const installedMap = new Map((installs || []).map((i) => [i.template_id, i.created_at]));
      const templates = (storeTemplates || []).map((tpl) => ({
        ...tpl,
        installed: installedMap.has(tpl.id),
        installed_at: installedMap.get(tpl.id) || null,
      }));

      return NextResponse.json({ templates });
    }

    const { data } = await admin.from("wa_template_library").select("*").order("category", { ascending: true });
    return NextResponse.json({ templates: data || [] });
  } catch (e) {
    console.error("[TEMPLATES GET] error:", e.message);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}

export async function POST(req) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { effectiveAccountId } = await resolveEffectiveAccount(user);
    const acctId = effectiveAccountId || user.id;

    const body = await req.json().catch(() => ({}));
    const { template_id, options = {} } = body;
    if (!template_id) {
      return NextResponse.json({ error: "template_id is required" }, { status: 400 });
    }

    const admin = getAdminClient();
    const { data: template, error: tplErr } = await admin
      .from("store_templates")
      .select("*")
      .eq("id", template_id)
      .eq("is_active", true)
      .maybeSingle();

    if (tplErr || !template) {
      return NextResponse.json({ error: "Template not found" }, { status: 404 });
    }

    const cfg = template.config || {};
    const installed = { products: 0, faqs: 0, policies: 0, coupons: 0, personality: false, greeting: false };

    // 1. Install products
    if (options.products !== false && Array.isArray(cfg.products) && cfg.products.length > 0) {
      const productRows = cfg.products.map((p) => ({
        account_id: acctId,
        name: p.name,
        description: p.description || "",
        price: Number(p.price) || 0,
        currency: p.currency || "EGP",
        category: p.category || template.category || "General",
        stock: Number(p.stock ?? 50),
        image_urls: Array.isArray(p.image_urls) ? p.image_urls : [],
        status: "active",
      }));
      const { data: insertedProds } = await admin.from("products").insert(productRows).select("id");
      installed.products = insertedProds?.length || 0;
    }

    // 2. Install FAQs
    if (options.faqs !== false && Array.isArray(cfg.faqs) && cfg.faqs.length > 0) {
      const faqRows = cfg.faqs.map((f) => ({
        account_id: acctId,
        question: f.question,
        answer: f.answer,
        category: f.category || "General",
      }));
      const { data: insertedFaqs } = await admin.from("faqs").insert(faqRows).select("id");
      installed.faqs = insertedFaqs?.length || 0;
    }

    // 3. Install Business Policies
    if (options.policies !== false && Array.isArray(cfg.policies) && cfg.policies.length > 0) {
      const policyRows = cfg.policies.map((p) => ({
        account_id: acctId,
        title: p.title,
        content: p.content,
        category: p.category || "General",
      }));
      const { data: insertedPolicies } = await admin.from("business_policies").insert(policyRows).select("id");
      installed.policies = insertedPolicies?.length || 0;
    }

    // 4. Install Coupons
    if (options.coupons !== false && Array.isArray(cfg.coupons) && cfg.coupons.length > 0) {
      for (const c of cfg.coupons) {
        const { error: cErr } = await admin.from("coupons").insert({
          account_id: acctId,
          code: c.code,
          type: c.type || "percentage",
          value: Number(c.value) || 10,
          min_order_value: Number(c.min_order_value) || 0,
          max_uses: c.max_uses || 100,
          is_active: true,
        });
        if (!cErr) installed.coupons++;
      }
    }

    // 5. Optional AI greeting / personality
    const accountUpdates = {};
    if (options.greeting !== false && cfg.greeting_message) {
      accountUpdates.auto_greeting_message = cfg.greeting_message;
      installed.greeting = true;
    }
    if (options.personality !== false && cfg.ai_personality?.tone) {
      accountUpdates.ai_personality = cfg.ai_personality.tone;
      installed.personality = true;
    }
    if (Object.keys(accountUpdates).length > 0) {
      await admin.from("accounts").update(accountUpdates).eq("id", acctId);
    }

    // Record install history
    await admin.from("store_template_installs").upsert(
      {
        account_id: acctId,
        template_id: template.id,
        installed_products: installed.products,
        installed_faqs: installed.faqs,
        installed_policies: installed.policies,
        installed_coupons: installed.coupons,
        installed_personality: installed.personality,
        installed_greeting: installed.greeting,
      },
      { onConflict: "account_id,template_id" }
    );

    return NextResponse.json({ success: true, installed });
  } catch (e) {
    console.error("[TEMPLATES POST] error:", e.message);
    return NextResponse.json({ error: "Failed to install template" }, { status: 500 });
  }
}
