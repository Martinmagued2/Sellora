import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createClient as createSupabaseAdmin } from "@supabase/supabase-js";
import { resolveEffectiveAccount } from "@/lib/team-auth";
import {
  detectPurchaseIntent,
  rankPersonalizedProducts,
  buildProactiveFollowUpSuggestions,
} from "@/lib/ai/customer-rag";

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

/**
 * GET /api/customers/[id]/intelligence
 *
 * Returns real, tenant-isolated customer intelligence for the Inbox & Customer Detail panel:
 *  - Structured customer preferences & memories (explicit / observed / inferred)
 *  - Live Purchase Intent score, level & signals
 *  - Discussed / considered products & unresolved issues
 *  - Real-catalog Personalized Product Recommendations (never fabricated)
 *  - Consent-safe Proactive Follow-Up suggestions
 */
export async function GET(request, context) {
  try {
    const { id: customerId } = await context.params;
    if (!customerId) {
      return NextResponse.json({ error: "Customer ID is required" }, { status: 400 });
    }

    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { effectiveAccountId } = await resolveEffectiveAccount(user);
    if (!effectiveAccountId) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const admin = getAdminClient();

    // Verify customer belongs strictly to this tenant
    const { data: customer } = await admin
      .from("customers")
      .select("id, account_id, name, phone, email, channel, platform, total_orders, total_spent, is_returning, tags, notes, last_active_at")
      .eq("id", customerId)
      .eq("account_id", effectiveAccountId)
      .maybeSingle();

    if (!customer) {
      return NextResponse.json({ error: "Customer not found" }, { status: 404 });
    }

    const [accountRes, memoriesRes, ordersRes, convsRes, productsRes] = await Promise.all([
      admin.from("accounts").select("currency").eq("id", effectiveAccountId).maybeSingle(),
      admin
        .from("customer_memories")
        .select("id, category, memory_key, memory_value, provenance, confidence, source, updated_at, expires_at")
        .eq("account_id", effectiveAccountId)
        .eq("customer_id", customerId)
        .eq("status", "active")
        .order("confidence", { ascending: false })
        .order("updated_at", { ascending: false })
        .limit(25),
      admin
        .from("orders")
        .select("id, order_number, total, currency, status, payment_status, items, created_at")
        .eq("account_id", effectiveAccountId)
        .eq("customer_id", customerId)
        .order("created_at", { ascending: false })
        .limit(10),
      admin
        .from("conversations")
        .select("id, status, channel, summary, escalation_status, escalation_category, escalation_reason, escalated_at, last_message_at")
        .eq("account_id", effectiveAccountId)
        .eq("customer_id", customerId)
        .order("last_message_at", { ascending: false })
        .limit(5),
      admin
        .from("products")
        .select("id, name, price, stock, category, description, variants, image_urls, status")
        .eq("account_id", effectiveAccountId)
        .eq("status", "active")
        .neq("hidden_from_ai", true)
        .order("stock", { ascending: false })
        .limit(40),
    ]);

    const currency = accountRes?.data?.currency || "EGP";
    const now = Date.now();
    const memories = (memoriesRes?.data || []).filter(
      (m) => !m.expires_at || new Date(m.expires_at).getTime() > now
    );
    const orders = ordersRes?.data || [];
    const conversations = convsRes?.data || [];
    const products = productsRes?.data || [];

    // Fetch latest incoming messages across this customer's recent conversations for live intent scoring
    const convIds = conversations.map((c) => c.id);
    let recentCustomerMessages = [];
    if (convIds.length > 0) {
      const { data: msgRows } = await admin
        .from("messages")
        .select("content, created_at")
        .eq("account_id", effectiveAccountId)
        .in("conversation_id", convIds)
        .eq("direction", "incoming")
        .order("created_at", { ascending: false })
        .limit(8);
      recentCustomerMessages = (msgRows || []).map((m) => m.content).filter(Boolean);
    }

    const discussedProducts = memories
      .filter((m) => m.category === "considered_product" || m.category === "product_interest")
      .map((m) => ({
        name: m.memory_value,
        provenance: m.provenance,
        confidence: Number(m.confidence) || 0.8,
        updatedAt: m.updated_at,
      }));

    const purchaseIntent = detectPurchaseIntent({
      message: recentCustomerMessages[0] || "",
      recentCustomerMessages: recentCustomerMessages.slice(1),
      discussedProductsCount: discussedProducts.length,
    });

    const unresolvedIssues = [
      ...conversations
        .filter(
          (c) =>
            c.status === "needs_attention" ||
            c.escalation_status === "open" ||
            c.escalation_status === "acknowledged"
        )
        .map((c) => ({
          type: "escalation",
          category: c.escalation_category || "general",
          status: c.escalation_status || "open",
          summary: c.escalation_reason || "Conversation flagged for human attention",
          at: c.escalated_at || c.last_message_at,
        })),
      ...memories
        .filter((m) => m.category === "unresolved_issue" || m.category === "complaint_history")
        .map((m) => ({
          type: m.category,
          category: m.category,
          status: m.category === "unresolved_issue" ? "open" : "recorded",
          summary: m.memory_value,
          at: m.updated_at,
        })),
    ];

    const recommendations = rankPersonalizedProducts({
      products,
      memories,
      orders,
      query: recentCustomerMessages.slice(0, 3).join(" "),
      limit: 3,
    });

    const followUpSuggestions = buildProactiveFollowUpSuggestions({
      customer,
      memories,
      orders,
      conversations,
      intent: purchaseIntent,
    });

    const preferences = memories.filter((m) =>
      [
        "preference_color",
        "preference_size",
        "preference_category",
        "preference_style",
        "preference_budget",
        "preference_brand",
        "preference_language",
        "price_sensitivity",
        "communication_preference",
        "purchase_pattern",
      ].includes(m.category)
    );

    const summaryParts = [];
    if (customer.total_orders > 0) {
      summaryParts.push(
        `Returning buyer (${customer.total_orders} order${customer.total_orders > 1 ? "s" : ""}, ${Number(customer.total_spent || 0).toLocaleString()} ${currency} spent)`
      );
    } else {
      summaryParts.push("Prospective customer (no orders yet)");
    }
    if (preferences.length > 0) {
      summaryParts.push(`${preferences.length} known preference${preferences.length > 1 ? "s" : ""}`);
    }
    if (unresolvedIssues.length > 0) {
      summaryParts.push(`${unresolvedIssues.length} open issue${unresolvedIssues.length > 1 ? "s" : ""}`);
    }

    return NextResponse.json({
      success: true,
      currency,
      summary: summaryParts.join(" · "),
      latestConversationSummary: conversations.find((c) => c.summary)?.summary || null,
      purchaseIntent,
      preferences,
      discussedProducts,
      unresolvedIssues,
      recommendations,
      followUpSuggestions,
    });
  } catch (err) {
    console.error("[CUSTOMER-INTELLIGENCE] API error:", err.message);
    return NextResponse.json({ error: "Failed to load customer intelligence" }, { status: 500 });
  }
}
