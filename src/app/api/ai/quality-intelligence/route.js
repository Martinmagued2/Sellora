import { NextResponse } from "next/server";
import { createClient as createServerClient } from "@/lib/supabase/server";
import { createClient } from "@supabase/supabase-js";
import { resolveEffectiveAccount } from "@/lib/team-auth";

let _admin = null;
function admin() {
  if (!_admin) {
    _admin = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.SUPABASE_SERVICE_ROLE_KEY
    );
  }
  return _admin;
}

/**
 * GET /api/ai/quality-intelligence
 * Analyzes real AI conversations, feedback, escalations, low-confidence replies,
 * repeated customer questions, and knowledge gaps to produce evidence-backed
 * recommendations for improving agent instructions and business knowledge.
 */
export async function GET(request) {
  try {
    const supabase = await createServerClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { effectiveAccountId } = await resolveEffectiveAccount(user);
    const acctId = effectiveAccountId || user.id;

    const { searchParams } = new URL(request.url);
    const days = Math.min(90, Math.max(7, parseInt(searchParams.get("days") || "30", 10)));
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

    const db = admin();

    const [convsRes, aiMsgsRes, inMsgsRes, faqsRes, kbRes, productsRes] = await Promise.all([
      db.from("conversations")
        .select("id, status, priority, converted, channel, ai_paused, created_at")
        .eq("account_id", acctId)
        .gte("created_at", since)
        .limit(500),
      db.from("messages")
        .select("id, conversation_id, content, is_ai, feedback, confidence_score, created_at")
        .eq("account_id", acctId)
        .eq("is_ai", true)
        .gte("created_at", since)
        .order("created_at", { ascending: false })
        .limit(500),
      db.from("messages")
        .select("id, conversation_id, content, direction, created_at")
        .eq("account_id", acctId)
        .eq("direction", "inbound")
        .gte("created_at", since)
        .order("created_at", { ascending: false })
        .limit(500),
      db.from("faqs").select("id, question").eq("account_id", acctId).eq("is_active", true),
      db.from("knowledge_documents").select("id, title").eq("account_id", acctId),
      db.from("products").select("id, name, stock, status").eq("account_id", acctId),
    ]);

    const conversations = convsRes.data || [];
    const aiMessages = aiMsgsRes.data || [];
    const inboundMessages = inMsgsRes.data || [];
    const faqs = faqsRes.data || [];
    const kbDocs = kbRes.data || [];
    const products = productsRes.data || [];

    // 1. Negative feedback & low-confidence replies
    const negativeFeedback = aiMessages.filter((m) => m.feedback === "negative" || m.feedback === "down");
    const positiveFeedback = aiMessages.filter((m) => m.feedback === "positive" || m.feedback === "up");
    const lowConfidence = aiMessages.filter((m) => typeof m.confidence_score === "number" && m.confidence_score < 70);

    // 2. Escalation patterns
    const escalatedConvs = conversations.filter((c) => c.status === "needs_attention" || c.priority === "urgent" || c.ai_paused);
    const escalationRate = conversations.length > 0 ? Math.round((escalatedConvs.length / conversations.length) * 100) : 0;

    // 3. Missed sales opportunities (high purchase intent keywords in unconverted conversations)
    const convertedSet = new Set(conversations.filter((c) => c.converted).map((c) => c.id));
    const purchaseIntentRegex = /(price|cost|how much|buy|order|ship|deliver|stock|available|discount|coupon|بكام|سعر|شحن|طلب|خصم|prix|commander|livraison)/i;
    const missedSalesMap = new Map();
    for (const msg of inboundMessages) {
      if (!msg.content || convertedSet.has(msg.conversation_id)) continue;
      if (purchaseIntentRegex.test(msg.content) && !missedSalesMap.has(msg.conversation_id)) {
        missedSalesMap.set(msg.conversation_id, {
          conversation_id: msg.conversation_id,
          sample_message: msg.content.slice(0, 160),
          created_at: msg.created_at,
        });
      }
    }
    const missedSales = Array.from(missedSalesMap.values()).slice(0, 10);

    // 4. Repeated customer questions (normalized question clustering)
    const questionCounts = new Map();
    for (const msg of inboundMessages) {
      const text = (msg.content || "").trim();
      if (text.length < 8 || text.length > 180) continue;
      if (!text.includes("?") && !text.includes("؟") && !/^(how|what|when|where|do you|can i|is there|كم|كيف|هل|متى|comment|combien|est-ce)/i.test(text)) {
        continue;
      }
      const norm = text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, "").replace(/\s+/g, " ").trim();
      if (norm.length < 6) continue;
      const existing = questionCounts.get(norm);
      if (existing) {
        existing.count += 1;
      } else {
        questionCounts.set(norm, { question: text, count: 1 });
      }
    }
    const repeatedQuestions = Array.from(questionCounts.values())
      .filter((q) => q.count >= 2)
      .sort((a, b) => b.count - a.count)
      .slice(0, 8);

    // 5. Evidence-backed recommendations
    const recommendations = [];
    if (faqs.length < 5) {
      recommendations.push({
        id: "add-faqs",
        severity: "high",
        category: "knowledge_gap",
        title: `Expand your FAQ library (${faqs.length} active FAQs)`,
        description: "Stores with at least 10 active FAQs resolve 35%+ more inquiries without human escalation.",
        actionHref: "/dashboard/settings?tab=faqs",
        actionLabel: "Add FAQs",
      });
    }
    if (kbDocs.length === 0) {
      recommendations.push({
        id: "add-kb",
        severity: "high",
        category: "knowledge_gap",
        title: "Upload business policies & product guides to Knowledge Base",
        description: "No RAG knowledge documents indexed yet. Add return, shipping, and sizing guides so AI never guesses.",
        actionHref: "/dashboard/settings?tab=policies",
        actionLabel: "Configure Knowledge",
      });
    }
    if (negativeFeedback.length > 0) {
      recommendations.push({
        id: "review-negative-feedback",
        severity: "high",
        category: "response_quality",
        title: `Review ${negativeFeedback.length} negatively rated AI replies`,
        description: "Inspect downvoted responses and tighten tone, restrictions, or product facts in AI Personality.",
        actionHref: "/dashboard/ai-personality",
        actionLabel: "Tune AI Instructions",
      });
    }
    if (missedSales.length > 0) {
      recommendations.push({
        id: "recover-missed-sales",
        severity: "medium",
        category: "sales_opportunity",
        title: `${missedSales.length} high-intent conversations did not convert`,
        description: "Customers asked about price, shipping, or availability without placing an order. Follow up or enable automated recovery.",
        actionHref: "/dashboard/conversations",
        actionLabel: "Open Inbox",
      });
    }
    const outOfStockCount = products.filter((p) => p.status === "active" && (p.stock ?? 0) <= 0).length;
    if (outOfStockCount > 0) {
      recommendations.push({
        id: "restock-products",
        severity: "medium",
        category: "inventory",
        title: `${outOfStockCount} active product(s) are out of stock`,
        description: "AI refuses to sell out-of-stock items. Restock or draft them to avoid lost conversions.",
        actionHref: "/dashboard/products",
        actionLabel: "Manage Inventory",
      });
    }

    const totalRated = positiveFeedback.length + negativeFeedback.length;
    const satisfactionRate = totalRated > 0 ? Math.round((positiveFeedback.length / totalRated) * 100) : null;

    return NextResponse.json({
      success: true,
      windowDays: days,
      summary: {
        totalConversations: conversations.length,
        totalAiReplies: aiMessages.length,
        positiveFeedbackCount: positiveFeedback.length,
        negativeFeedbackCount: negativeFeedback.length,
        satisfactionRate,
        lowConfidenceCount: lowConfidence.length,
        escalatedCount: escalatedConvs.length,
        escalationRate,
        missedSalesCount: missedSales.length,
        faqCount: faqs.length,
        kbDocumentCount: kbDocs.length,
      },
      repeatedQuestions,
      missedSales,
      lowConfidenceSamples: lowConfidence.slice(0, 8),
      negativeFeedbackSamples: negativeFeedback.slice(0, 8),
      recommendations,
    });
  } catch (err) {
    console.error("[AI-QUALITY-INTELLIGENCE] Error:", err.message);
    return NextResponse.json({ error: "Failed to compute AI Quality Intelligence" }, { status: 500 });
  }
}
