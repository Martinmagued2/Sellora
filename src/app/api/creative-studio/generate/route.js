import { NextResponse } from "next/server";
import { generateText } from "ai";
import { getAuthUser } from "@/lib/auth-helper";
import { buildFullProviderChain } from "@/lib/ai/provider-chain";

/**
 * POST /api/creative-studio/generate
 *
 * Authenticated AI ad-copy generator backed by Sellora's live LLM provider chain.
 * Never fabricates fake customer counts, reviews, or social proof numbers.
 */
export async function POST(req) {
  try {
    const user = await getAuthUser(req);
    if (!user) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }

    const { productName, targetAudience, campaignStyle, productDescription } = await req.json();

    const name = String(productName || "").trim().slice(0, 120);
    if (!name) {
      return NextResponse.json({ success: false, error: "productName is required" }, { status: 400 });
    }

    const style = String(campaignStyle || "Modern & Clean").trim().slice(0, 60);
    const audience = String(targetAudience || "Online Shoppers").trim().slice(0, 120);
    const desc = String(productDescription || "").trim().slice(0, 400);

    const providers = buildFullProviderChain();
    if (!providers || providers.length === 0) {
      return NextResponse.json(
        { success: false, error: "No AI provider is configured to generate campaign assets." },
        { status: 503 }
      );
    }

    const prompt = `Create concise, authentic social-commerce ad copy for a real merchant product.
Product: ${name}
${desc ? `Details: ${desc}` : ""}
Target Audience: ${audience}
Campaign Style: ${style}

STRICT RULES:
- NEVER invent fake customer counts (e.g., "4,000 customers", "10,000+ buyers"), fake discounts, or fabricated customer review quotes.
- Keep copy honest, compelling, and specific to the product.
- Respond ONLY with valid JSON:
{
  "headline": "short punchy headline (<= 80 chars)",
  "body": "2-sentence authentic product pitch (<= 240 chars)",
  "cta": "short action button text (<= 35 chars)",
  "visualTheme": "short art direction note for photography/design (<= 90 chars)"
}`;

    let lastError = null;
    for (const provider of providers.slice(0, 3)) {
      try {
        const result = await generateText({
          model: provider.model,
          prompt,
          maxTokens: 300,
          temperature: 0.7,
        });
        const raw = result?.text || "";
        const match = raw.match(/\{[\s\S]*\}/);
        if (!match) continue;
        const parsed = JSON.parse(match[0]);
        if (parsed.headline && parsed.body) {
          return NextResponse.json({
            success: true,
            provider: provider.name,
            asset: {
              productName: name,
              campaignStyle: style,
              headline: String(parsed.headline).slice(0, 140),
              body: String(parsed.body).slice(0, 400),
              cta: String(parsed.cta || "Shop Now").slice(0, 60),
              visualTheme: String(parsed.visualTheme || "Clean product showcase lighting").slice(0, 140),
              generatedAt: new Date().toISOString(),
            },
          });
        }
      } catch (err) {
        lastError = err;
      }
    }

    return NextResponse.json(
      { success: false, error: lastError?.message || "AI providers temporarily unavailable" },
      { status: 503 }
    );
  } catch (error) {
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}
