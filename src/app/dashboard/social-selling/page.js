'use client';

import { useState, useEffect } from 'react';
import {
  Link as LinkIcon,
  CheckCircle,
  ShoppingBag,
  ArrowUpRight,
  Loader2,
  Save,
  Check,
} from 'lucide-react';
import { createClient } from "@/lib/supabase/client";
import { useEffectiveAccount } from "@/lib/account-context";
import { useCurrentStore } from "@/lib/store-context";
import { useToast } from "../components/ToastProvider";

const PERSONA_LABELS = {
  strict: 'Strict',
  friendly_negotiator: 'Friendly Negotiator',
  generous_closer: 'Generous Closer',
};

export default function SocialSellingPage() {
  const toast = useToast();
  const { effectiveAccountId } = useEffectiveAccount();
  const { currentStoreId } = useCurrentStore();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [isEnabled, setIsEnabled] = useState(true);
  const [maxDiscount, setMaxDiscount] = useState(15);
  const [minMargin, setMinMargin] = useState(25);
  const [personality, setPersonality] = useState('friendly_negotiator');
  const [copiedLink, setCopiedLink] = useState(false);
  const [storeSlug, setStoreSlug] = useState('');
  const [resolvedStoreId, setResolvedStoreId] = useState(null);
  const [sampleProduct, setSampleProduct] = useState(null);

  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://sellorachat.com';
  const offeredDiscount = Math.min(maxDiscount, 12);
  const sampleCheckoutLink = storeSlug
    ? `${origin}/store/${storeSlug}?discount=HAGGLE${offeredDiscount}`
    : `${origin}/dashboard/stores`;

  const basePrice = Number(sampleProduct?.price) > 0 ? Number(sampleProduct.price) * 2 : 1200;
  const discountedPrice = basePrice * (1 - offeredDiscount / 100);
  const bundleTitle = sampleProduct?.name ? `2x ${sampleProduct.name}` : '2x Store Bundle';

  useEffect(() => {
    const loadHaggleSettings = async () => {
      try {
        const supabase = createClient();
        const { data: { user } } = await supabase.auth.getUser();
        if (!user) return;
        const acctId = effectiveAccountId || user.id;

        const [storeRes, prodRes] = await Promise.all([
          currentStoreId
            ? supabase.from('stores').select('id, slug').eq('id', currentStoreId).eq('account_id', acctId).maybeSingle()
            : supabase.from('stores').select('id, slug').eq('account_id', acctId).limit(1).maybeSingle(),
          supabase.from('products').select('name, price').eq('account_id', acctId).eq('status', 'active').limit(1).maybeSingle(),
        ]);

        const targetStoreKey = storeRes.data?.id || null;
        setResolvedStoreId(targetStoreKey);
        if (storeRes.data?.slug) setStoreSlug(storeRes.data.slug);
        if (prodRes.data) setSampleProduct(prodRes.data);

        if (targetStoreKey) {
          const { data: haggleData } = await supabase
            .from('social_haggle_settings')
            .select('*')
            .eq('store_id', targetStoreKey)
            .maybeSingle();

          if (haggleData) {
            setIsEnabled(haggleData.is_enabled ?? true);
            setMaxDiscount(haggleData.max_discount_pct ?? 15);
            setMinMargin(haggleData.min_margin_pct ?? 25);
            setPersonality(haggleData.personality_style || 'friendly_negotiator');
          }
        }
      } catch (err) {
        console.error("Failed to load haggle settings:", err);
      } finally {
        setLoading(false);
      }
    };
    loadHaggleSettings();
  }, [effectiveAccountId, currentStoreId]);

  const handleSaveHaggleSettings = async (
    nextEnabled = isEnabled,
    nextMax = maxDiscount,
    nextMargin = minMargin,
    nextPersona = personality
  ) => {
    try {
      setSaving(true);
      const supabase = createClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;
      const targetStoreKey = resolvedStoreId || currentStoreId;
      if (!targetStoreKey) {
        toast?.error("Create a store first before saving negotiation guardrails.");
        return;
      }

      const { error } = await supabase.from('social_haggle_settings').upsert(
        {
          store_id: targetStoreKey,
          is_enabled: nextEnabled,
          max_discount_pct: nextMax,
          min_margin_pct: nextMargin,
          personality_style: nextPersona,
        },
        { onConflict: 'store_id' }
      );
      if (error) throw error;

      setSaved(true);
      toast?.success("Negotiation guardrails saved");
      setTimeout(() => setSaved(false), 2000);
    } catch (err) {
      console.error("Save error:", err);
      toast?.error("Failed to save haggle settings: " + (err.message || "Unknown error"));
    } finally {
      setSaving(false);
    }
  };

  const handleCopyLink = () => {
    navigator.clipboard.writeText(sampleCheckoutLink);
    setCopiedLink(true);
    toast?.success("Checkout link copied");
    setTimeout(() => setCopiedLink(false), 2000);
  };

  if (loading) {
    return (
      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", minHeight: "60vh" }}>
        <Loader2 size={28} className="spin" style={{ color: "var(--accent-primary)" }} />
      </div>
    );
  }

  return (
    <div style={{ maxWidth: 1120, paddingBottom: "var(--space-2xl)" }}>
      <div className="page-header">
        <div>
          <h1>Social Selling</h1>
          <p style={{ color: "var(--text-tertiary)", fontSize: 13, marginTop: 4 }}>
            Set discount limits and margin guardrails enforced by your AI Sales Agent during DM negotiations.
          </p>
        </div>
        <div className="page-header-actions">
          <button
            type="button"
            onClick={() => {
              const nextVal = !isEnabled;
              setIsEnabled(nextVal);
              handleSaveHaggleSettings(nextVal, maxDiscount, minMargin, personality);
            }}
            className="btn btn-secondary btn-sm"
          >
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: "50%",
                background: isEnabled ? "var(--accent-green)" : "var(--text-tertiary)",
                display: "inline-block",
              }}
            />
            {isEnabled ? 'Negotiation active' : 'Negotiation paused'}
          </button>
          <button
            type="button"
            onClick={() => handleSaveHaggleSettings()}
            disabled={saving}
            className="btn btn-primary btn-sm"
          >
            {saved ? <><Check size={14} /> Saved</> : saving ? <><Loader2 size={14} className="spin" /> Saving...</> : <><Save size={14} /> Save Rules</>}
          </button>
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))", gap: 20 }}>
        {/* Guardrail Controls */}
        <div className="dashboard-panel" style={{ padding: 24 }}>
          <h3 style={{ fontSize: 15, fontWeight: 600, marginBottom: 20, color: "var(--text-primary)" }}>
            Negotiation Guardrails
          </h3>

          <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
            <div>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13, fontWeight: 500, marginBottom: 8, color: "var(--text-secondary)" }}>
                <span>Maximum discount cap</span>
                <span style={{ color: "var(--text-primary)", fontVariantNumeric: "tabular-nums", fontWeight: 600 }}>{maxDiscount}%</span>
              </div>
              <input
                type="range"
                min="5"
                max="40"
                value={maxDiscount}
                onChange={(e) => setMaxDiscount(parseInt(e.target.value, 10))}
                style={{ width: "100%", accentColor: "var(--accent-primary)" }}
              />
              <p style={{ fontSize: 12, color: "var(--text-tertiary)", marginTop: 6 }}>
                The Sales Agent will never offer above {maxDiscount}% in any channel conversation.
              </p>
            </div>

            <div>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13, fontWeight: 500, marginBottom: 8, color: "var(--text-secondary)" }}>
                <span>Minimum profit margin floor</span>
                <span style={{ color: "var(--text-primary)", fontVariantNumeric: "tabular-nums", fontWeight: 600 }}>{minMargin}%</span>
              </div>
              <input
                type="range"
                min="10"
                max="50"
                value={minMargin}
                onChange={(e) => setMinMargin(parseInt(e.target.value, 10))}
                style={{ width: "100%", accentColor: "var(--accent-primary)" }}
              />
              <p style={{ fontSize: 12, color: "var(--text-tertiary)", marginTop: 6 }}>
                Discounts stop automatically before margin falls below {minMargin}%.
              </p>
            </div>

            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label">Negotiation posture</label>
              <select
                value={personality}
                onChange={(e) => setPersonality(e.target.value)}
                className="form-input"
              >
                <option value="strict">Strict — Firm pricing, protect margin</option>
                <option value="friendly_negotiator">Friendly Negotiator — Balanced discount for fast closes</option>
                <option value="generous_closer">Generous Closer — Prioritize conversion volume</option>
              </select>
            </div>
          </div>
        </div>

        {/* Live Preview */}
        <div className="dashboard-panel" style={{ padding: 24, display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 20 }}>
          <div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
              <h3 style={{ fontSize: 15, fontWeight: 600, color: "var(--text-primary)", margin: 0 }}>
                Negotiation Preview
              </h3>
              <span style={{ fontSize: 11.5, color: "var(--text-tertiary)" }}>
                {PERSONA_LABELS[personality] || personality}
              </span>
            </div>

            <div style={{ background: "var(--bg-primary)", border: "1px solid var(--border-subtle)", borderRadius: 10, padding: 16, display: "flex", flexDirection: "column", gap: 12, fontSize: 13 }}>
              <div style={{ background: "var(--bg-secondary)", padding: "10px 14px", borderRadius: 8, border: "1px solid var(--border-subtle)", maxWidth: "85%", color: "var(--text-secondary)" }}>
                &ldquo;Hey! Can you give me a discount if I order 2 today?&rdquo;
              </div>
              <div style={{ background: "rgba(99, 102, 241, 0.08)", border: "1px solid rgba(99, 102, 241, 0.22)", padding: "12px 14px", borderRadius: 8, maxWidth: "92%", marginLeft: "auto", color: "var(--text-primary)" }}>
                <div>
                  {isEnabled
                    ? `I can offer ${offeredDiscount}% off when you bundle 2 today — here is your checkout link.`
                    : `Negotiation is currently paused — I will quote standard catalog pricing without discounts.`}
                </div>
                <div style={{ background: "var(--bg-primary)", border: "1px solid var(--border-subtle)", padding: "10px 12px", borderRadius: 8, display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 10, gap: 12 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <ShoppingBag size={16} style={{ color: "var(--accent-primary-light)" }} />
                    <div>
                      <div style={{ fontWeight: 600, fontSize: 12.5, color: "var(--text-primary)" }}>{bundleTitle}</div>
                      <div style={{ fontSize: 11.5, color: "var(--text-tertiary)", fontVariantNumeric: "tabular-nums" }}>
                        {isEnabled ? (
                          <>
                            <span style={{ textDecoration: "line-through" }}>EGP {basePrice.toLocaleString()}</span>
                            {" → "}
                            <strong style={{ color: "var(--accent-green)" }}>EGP {Math.round(discountedPrice).toLocaleString()}</strong>
                          </>
                        ) : (
                          <span>EGP {basePrice.toLocaleString()}</span>
                        )}
                      </div>
                    </div>
                  </div>
                  <a
                    href={sampleCheckoutLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-primary btn-sm"
                    style={{ fontSize: 11.5, padding: "5px 10px" }}
                  >
                    Open Link <ArrowUpRight size={12} />
                  </a>
                </div>
              </div>
            </div>
          </div>

          <div style={{ paddingTop: 14, borderTop: "1px solid var(--border-subtle)", display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ fontSize: 12, color: "var(--text-tertiary)", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span>Storefront checkout link</span>
              <button
                type="button"
                onClick={handleCopyLink}
                style={{ background: "none", border: "none", color: "var(--accent-primary-light)", cursor: "pointer", fontWeight: 600, display: "flex", alignItems: "center", gap: 4, fontSize: 12 }}
              >
                {copiedLink ? <CheckCircle size={13} /> : <LinkIcon size={13} />}
                {copiedLink ? 'Copied' : 'Copy link'}
              </button>
            </div>
            <div style={{ background: "var(--bg-primary)", padding: "8px 12px", borderRadius: 8, border: "1px solid var(--border-subtle)", fontFamily: "monospace", fontSize: 11.5, color: "var(--text-tertiary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {sampleCheckoutLink}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
