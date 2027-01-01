"use client";

import { useState, useEffect } from "react";
import {
  CreditCard, Check, ArrowRight, Download, Shield,
  Zap, Star, Crown, ChevronRight, ExternalLink, Smartphone, Building2
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { useEffectiveAccount } from "@/lib/account-context";
import { useToast } from "../components/ToastProvider";
import { useConfirm } from "../components/ConfirmProvider";
import { getPlanLimits } from "@/lib/plan-limits";
import { SAFE_ACCOUNT_FIELDS } from "@/lib/safe-fields";

export default function BillingPage() {
  const toast = useToast();
  const confirmAction = useConfirm();
  const { effectiveAccountId, role } = useEffectiveAccount();
  const [account, setAccount] = useState(null);
  const [loading, setLoading] = useState(true);
  const [purchasingPlan, setPurchasingPlan] = useState(null);
  const [cancelling, setCancelling] = useState(false);
  const [billingCycle, setBillingCycle] = useState("monthly");
  const [usageStats, setUsageStats] = useState({ conversations: 0, aiReplies: 0, products: 0 });
  const [billingAddress, setBillingAddress] = useState({ street: "", city: "", state: "", postal_code: "", country: "EG" });
  const [showAddressForm, setShowAddressForm] = useState(false);
  const [addressSaving, setAddressSaving] = useState(false);
  const [invoices, setInvoices] = useState([]);
  const [instaPayPlan, setInstaPayPlan] = useState(null);
  const [instaPayRef, setInstaPayRef] = useState("");
  const [instaPaySender, setInstaPaySender] = useState("");
  const [instaPayMeta, setInstaPayMeta] = useState({ instapayHandle: null, walletNumber: null, stripeEnabled: false, requests: [] });
  const supabase = createClient();

  useEffect(() => {
    fetch("/api/billing/instapay-request")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d) setInstaPayMeta(d);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const fetchAccount = async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (user) {
        const acctId = effectiveAccountId || user.id;
        const { data } = await supabase.from("accounts").select(SAFE_ACCOUNT_FIELDS).eq("id", acctId).single();
        if (data) {
          setAccount(data);
          if (data.billing_address) setBillingAddress(data.billing_address);
        }

        // Fetch usage stats
        const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
        const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
        try {
          const [aiRes, convRes, prodRes, paymentRes] = await Promise.all([
            supabase.from("rate_limits").select("*", { count: "exact", head: true }).eq("email", acctId).eq("action", "ai_auto_reply").gte("created_at", oneDayAgo),
            supabase.from("conversations").select("id", { count: "exact", head: true }).eq("account_id", acctId).gte("created_at", thirtyDaysAgo),
            supabase.from("products").select("id", { count: "exact", head: true }).eq("account_id", acctId),
            supabase.from("payments").select("*").eq("account_id", acctId).not("plan_purchased", "is", null).order("created_at", { ascending: false }).limit(20),
          ]);
          setUsageStats({
            aiReplies: aiRes.count || 0,
            conversations: convRes.count || 0,
            products: prodRes.count || 0,
          });
          if (paymentRes.data) setInvoices(paymentRes.data);
        } catch (e) {}
      }
      setLoading(false);
    };
    fetchAccount();
  }, [supabase, effectiveAccountId]);

  const handleSubscribe = async (planId) => {
    if (role !== "owner") {
      toast.error("Only the workspace owner can manage subscription billing.");
      return;
    }
    const canonicalPlan = planId === "pro" ? "professional" : planId;
    if (instaPayMeta.stripeEnabled) {
      setPurchasingPlan(planId);
      try {
        const res = await fetch("/api/billing/checkout", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ plan: canonicalPlan, interval: billingCycle, billing_cycle: billingCycle }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Failed to start checkout");
        if (data.url) {
          window.location.href = data.url;
          return;
        }
      } catch (err) {
        toast.error("Checkout error: " + err.message);
      } finally {
        setPurchasingPlan(null);
      }
      return;
    }
    // Open manual InstaPay verification flow
    setInstaPayPlan(canonicalPlan === "professional" ? "pro" : canonicalPlan);
  };

  const handleSubmitInstaPay = async (e) => {
    e.preventDefault();
    if (!instaPayPlan || !instaPayRef.trim()) {
      toast.error("Please enter your InstaPay transaction reference.");
      return;
    }
    setPurchasingPlan(instaPayPlan);
    try {
      const res = await fetch("/api/billing/instapay-request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          plan: instaPayPlan,
          billing_cycle: billingCycle,
          transaction_ref: instaPayRef.trim(),
          sender_handle: instaPaySender.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Submission failed");
      toast.success(data.message || "Submitted for manual verification!");
      setInstaPayMeta((prev) => ({ ...prev, requests: [data.request, ...(prev.requests || [])] }));
      setInstaPayPlan(null);
      setInstaPayRef("");
      setInstaPaySender("");
    } catch (err) {
      toast.error(err.message);
    } finally {
      setPurchasingPlan(null);
    }
  };

  const handleCancelSubscription = async () => {
    if (role !== "owner") {
      toast.error("Only the workspace owner can cancel the subscription.");
      return;
    }
    const confirmed = await confirmAction({
      title: "Cancel Subscription?",
      message: "Your workspace will keep access until the end of the current billing period. You can resubscribe at any time.",
      confirmText: "Cancel Subscription",
      danger: true,
    });
    if (!confirmed) return;

    setCancelling(true);
    try {
      const res = await fetch("/api/payments/cancel-subscription", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "merchant_requested" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to cancel subscription");
      setAccount((prev) => prev ? { ...prev, plan_status: data.plan_status } : prev);
      toast.success("Subscription cancellation scheduled. Access remains active until period end.");
    } catch (err) {
      toast.error(err.message || "Failed to cancel subscription");
    } finally {
      setCancelling(false);
    }
  };

  const plans = [
    {
      name: "starter",
      price: 999,
      annualPrice: 9588,
      currency: "EGP",
      color: "var(--accent-green)",
      features: [
        "All 5 channels (WhatsApp, IG, FB, Telegram, Email)",
        "25 products",
        "50 AI replies/day (Fast AI)",
        "100 conversations/mo",
        "30-day message history",
        "Basic analytics",
        "Email support",
      ],
    },
    {
      name: "professional",
      price: 2499,
      annualPrice: 23988,
      currency: "EGP",
      color: "var(--accent-primary-light)",
      popular: true,
      features: [
        "All 5 channels (WhatsApp, IG, FB, Telegram, Email)",
        "Unlimited products",
        "500 AI replies/day (Smart AI)",
        "1,000 conversations/mo",
        "6-month message history",
        "Full analytics dashboard",
        "Webhook integrations",
        "3 team members",
        "5 broadcast campaigns/mo",
        "Priority support",
      ],
    },
    {
      name: "business",
      price: 5999,
      annualPrice: 57588,
      currency: "EGP",
      color: "var(--accent-orange)",
      features: [
        "All 5 channels (WhatsApp, IG, FB, Telegram, Email)",
        "Unlimited everything",
        "Unlimited AI (Gemini 2.5 Flash)",
        "Unlimited conversations",
        "Unlimited message history",
        "Full analytics + CSV export",
        "Webhook integrations",
        "Unlimited team members",
        "Unlimited campaigns",
        "Dedicated support",
      ],
    },
  ];

  const currentPlanName = account?.plan || "starter";
  const currentPlan = plans.find((p) => p.name === currentPlanName) || plans[0];

  return (
    <>
      <div className="page-header">
        <h1>Billing & Subscription</h1>
      </div>

      {loading ? (
        <div style={{ padding: "var(--space-3xl)", textAlign: "center", color: "var(--text-tertiary)" }}>Loading billing details...</div>
      ) : (
        <>
          {/* Current Plan */}
          <div style={{
            background: "var(--bg-card)", border: "1px solid var(--border-accent)",
            borderRadius: "var(--radius-xl)", padding: "var(--space-xl)",
            marginBottom: "var(--space-xl)", position: "relative", overflow: "hidden",
          }}>
            <div style={{
              position: "absolute", top: 0, left: 0, right: 0, height: 3,
              background: "var(--accent-gradient)",
            }} />
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: "var(--space-md)", marginBottom: "var(--space-sm)" }}>
                  <Crown size={20} style={{ color: "var(--accent-primary-light)" }} />
                  <span style={{ fontSize: "var(--font-size-sm)", fontWeight: 600, color: "var(--accent-primary-light)", textTransform: "uppercase", letterSpacing: 1 }}>
                    Current Plan
                  </span>
                </div>
                <h2 style={{ fontSize: "var(--font-size-3xl)", fontWeight: 800, marginBottom: "var(--space-xs)", textTransform: "capitalize" }}>
                  {currentPlan.name}
                </h2>
                <p style={{ fontSize: "var(--font-size-sm)", color: "var(--text-tertiary)" }}>
                  {currentPlan.price} {currentPlan.currency}/month
                </p>
              </div>
              <div style={{ textAlign: "right" }}>
                <div style={{ fontSize: "var(--font-size-sm)", color: "var(--text-tertiary)", marginBottom: "var(--space-sm)" }}>
                  This billing period
                </div>
                {(() => {
                  const limits = getPlanLimits(currentPlanName);
                  const maxConv = limits.conversations_per_month;
                  const convPercent = maxConv === -1 ? 0 : Math.min((usageStats.conversations / maxConv) * 100, 100);
                  const maxAi = limits.ai_replies_per_day;
                  const aiPercent = maxAi === -1 ? 0 : Math.min((usageStats.aiReplies / maxAi) * 100, 100);
                  return (
                    <>
                      <div style={{ fontSize: "var(--font-size-lg)", fontWeight: 700, marginBottom: 4 }}>
                        {usageStats.conversations}<span style={{ fontSize: "var(--font-size-sm)", fontWeight: 400, color: "var(--text-tertiary)" }}> / {maxConv === -1 ? "∞" : maxConv} conversations</span>
                      </div>
                      <div style={{ height: 6, borderRadius: 3, background: "var(--bg-glass)", marginTop: "var(--space-xs)", width: 280 }}>
                        <div style={{ height: "100%", borderRadius: 3, width: `${convPercent}%`, background: convPercent > 80 ? "var(--accent-orange)" : "var(--accent-gradient)" }} />
                      </div>
                      <div style={{ fontSize: "var(--font-size-sm)", fontWeight: 700, marginTop: "var(--space-sm)", marginBottom: 4 }}>
                        {usageStats.aiReplies}<span style={{ fontSize: "var(--font-size-sm)", fontWeight: 400, color: "var(--text-tertiary)" }}> / {maxAi === -1 ? "∞" : maxAi} AI replies today</span>
                      </div>
                      <div style={{ height: 6, borderRadius: 3, background: "var(--bg-glass)", marginTop: "var(--space-xs)", width: 280 }}>
                        <div style={{ height: "100%", borderRadius: 3, width: `${aiPercent}%`, background: aiPercent > 80 ? "var(--accent-orange)" : "var(--accent-gradient)" }} />
                      </div>
                    </>
                  );
                })()}
              </div>
            </div>
          </div>

          {/* Plans Comparison */}
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12, marginBottom: "var(--space-lg)" }}>
            <h3 style={{ fontWeight: 700, margin: 0 }}>Change Plan</h3>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <div style={{ display: "inline-flex", background: "var(--bg-glass)", border: "1px solid var(--border-subtle)", borderRadius: "var(--radius-full)", padding: 3 }}>
                <button
                  type="button"
                  onClick={() => setBillingCycle("monthly")}
                  className={`btn btn-sm ${billingCycle === "monthly" ? "btn-primary" : "btn-ghost"}`}
                  style={{ borderRadius: "var(--radius-full)", padding: "4px 14px", fontSize: 12 }}
                >
                  Monthly
                </button>
                <button
                  type="button"
                  onClick={() => setBillingCycle("annual")}
                  className={`btn btn-sm ${billingCycle === "annual" ? "btn-primary" : "btn-ghost"}`}
                  style={{ borderRadius: "var(--radius-full)", padding: "4px 14px", fontSize: 12 }}
                >
                  Annual (Save 20%)
                </button>
              </div>
              {role === "owner" && account?.plan_status === "active" && (
                <button
                  type="button"
                  onClick={handleCancelSubscription}
                  disabled={cancelling}
                  className="btn btn-secondary btn-sm"
                  style={{ color: "var(--accent-red)", borderColor: "rgba(239, 68, 68, 0.3)" }}
                >
                  {cancelling ? "Cancelling..." : "Cancel Subscription"}
                </button>
              )}
            </div>
          </div>
          <div style={{
            display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
            gap: "var(--space-lg)", marginBottom: "var(--space-2xl)",
          }}>
            {plans.map((plan, i) => {
              const isCurrent = plan.name === currentPlanName;
              const displayPrice = billingCycle === "annual" ? plan.annualPrice : plan.price;
              return (
                <div key={i} className="glass-card" style={{
                  padding: "var(--space-xl)",
                  borderColor: isCurrent ? "var(--accent-primary)" : undefined,
                  boxShadow: isCurrent ? "var(--shadow-glow)" : undefined,
                  position: "relative",
                }}>
                  {plan.popular && (
                    <div style={{ position: "absolute", top: "var(--space-md)", insetInlineEnd: "var(--space-md)" }}>
                      <span className="badge badge-primary">Popular</span>
                    </div>
                  )}
                  <div style={{ fontSize: "var(--font-size-sm)", fontWeight: 600, color: plan.color, marginBottom: "var(--space-sm)", textTransform: "capitalize" }}>
                    {plan.name}
                  </div>
                  <div style={{ display: "flex", alignItems: "baseline", gap: 4, marginBottom: "var(--space-lg)" }}>
                    <span style={{ fontSize: "var(--font-size-4xl)", fontWeight: 900, lineHeight: 1 }}>{displayPrice.toLocaleString()}</span>
                    <span style={{ fontSize: "var(--font-size-sm)", fontWeight: 700, color: "var(--text-secondary)" }}>{plan.currency}</span>
                    <span style={{ fontSize: "var(--font-size-sm)", color: "var(--text-tertiary)", marginInlineStart: 2 }}>{billingCycle === "annual" ? "/yr" : "/mo"}</span>
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-sm)", marginBottom: "var(--space-xl)" }}>
                    {plan.features.map((f, j) => (
                      <div key={j} style={{ display: "flex", alignItems: "center", gap: "var(--space-sm)", fontSize: "var(--font-size-sm)", color: "var(--text-secondary)" }}>
                        <Check size={14} style={{ color: "var(--accent-green)", flexShrink: 0 }} />
                        {f}
                      </div>
                    ))}
                  </div>
                  <button 
                    className={`btn ${isCurrent ? "btn-secondary" : "btn-primary"}`} 
                    style={{ width: "100%" }} 
                    disabled={isCurrent || purchasingPlan === plan.name}
                    onClick={() => handleSubscribe(plan.name)}
                  >
                    {purchasingPlan === plan.name ? "Redirecting..." : isCurrent ? "Current Plan" : "Upgrade securely"}
                  </button>
                </div>
              );
            })}
          </div>

          {/* Plan Comparison Table */}
          <div className="dashboard-panel" style={{ marginBottom: "var(--space-2xl)", overflowX: "auto" }}>
            <div className="dashboard-panel-header">
              <h3>Plan Comparison</h3>
            </div>
            <div className="dashboard-panel-body" style={{ padding: "var(--space-lg)" }}>
              <table className="billing-comparison-table">
                <thead>
                  <tr>
                    <th>Feature</th>
                    <th>Starter (999 EGP)</th>
                    <th>Professional (2,499 EGP)</th>
                    <th>Business (5,999 EGP)</th>
                  </tr>
                </thead>
                <tbody>
                  <tr><td>Connected Channels</td><td>All 5</td><td>All 5</td><td>All 5</td></tr>
                  <tr><td>Products</td><td>25</td><td>✓ Unlimited</td><td>✓ Unlimited</td></tr>
                  <tr><td>AI Replies/Day</td><td>50 (Fast AI)</td><td>500 (Smart AI)</td><td>✓ Unlimited (Premium)</td></tr>
                  <tr><td>Conversations/Month</td><td>100</td><td>1,000</td><td>✓ Unlimited</td></tr>
                  <tr><td>Message History</td><td>30 days</td><td>6 months</td><td>✓ Unlimited</td></tr>
                  <tr><td>Analytics</td><td>Basic</td><td>✓ Full Dashboard</td><td>✓ Full + CSV Export</td></tr>
                  <tr><td>AI Cart & Orders</td><td className="x-icon">✗</td><td className="check-icon">✓</td><td className="check-icon">✓</td></tr>
                  <tr><td>Webhook Integrations</td><td className="x-icon">✗</td><td className="check-icon">✓</td><td className="check-icon">✓</td></tr>
                  <tr><td>Team Members</td><td>1 (Owner)</td><td>3</td><td>✓ Unlimited</td></tr>
                  <tr><td>Broadcast Campaigns</td><td className="x-icon">✗</td><td>5/month</td><td>✓ Unlimited</td></tr>
                  <tr><td>Flow Builder</td><td className="x-icon">✗</td><td className="check-icon">✓</td><td className="check-icon">✓</td></tr>
                  <tr><td>Public Storefront</td><td className="check-icon">✓</td><td className="check-icon">✓</td><td className="check-icon">✓</td></tr>
                  <tr><td>Support</td><td>Email</td><td>Priority</td><td>Dedicated</td></tr>
                </tbody>
              </table>
            </div>
          </div>

          {/* Egyptian Payment Methods Coming Soon */}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "var(--space-lg)", marginBottom: "var(--space-2xl)" }}>
            <div className="dashboard-panel">
              <div className="dashboard-panel-header">
                <h3>Payment Methods</h3>
              </div>
              <div className="dashboard-panel-body" style={{ padding: "var(--space-xl)" }}>
                <p style={{ color: "var(--text-secondary)", fontSize: "var(--font-size-sm)", marginBottom: "var(--space-md)" }}>
                  Subscriptions are activated via manually verified InstaPay / Mobile Wallet transfers{instaPayMeta.stripeEnabled ? " or Stripe card checkout" : ""}.
                </p>
                <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-sm)" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "var(--space-md)", background: "var(--bg-glass)", padding: "var(--space-md)", borderRadius: "var(--radius-md)", border: "1px solid var(--border-subtle)" }}>
                    <div style={{ background: "rgba(99, 102, 241, 0.12)", color: "var(--accent-primary-light)", padding: 8, borderRadius: 8 }}><Zap size={18} /></div>
                    <div>
                      <div style={{ fontWeight: 500 }}>InstaPay Transfer</div>
                      <div style={{ fontSize: 12, color: "var(--text-tertiary)" }}>{instaPayMeta.instapayHandle || "Verified manually after transfer submission"}</div>
                    </div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: "var(--space-md)", background: "var(--bg-glass)", padding: "var(--space-md)", borderRadius: "var(--radius-md)", border: "1px solid var(--border-subtle)" }}>
                    <div style={{ background: "rgba(16, 185, 129, 0.12)", color: "var(--accent-green)", padding: 8, borderRadius: 8 }}><Smartphone size={18} /></div>
                    <div>
                      <div style={{ fontWeight: 500 }}>Vodafone Cash / Mobile Wallet</div>
                      <div style={{ fontSize: 12, color: "var(--text-tertiary)" }}>{instaPayMeta.walletNumber || "Available for Egyptian merchants"}</div>
                    </div>
                  </div>
                </div>

                {instaPayPlan && (
                  <form onSubmit={handleSubmitInstaPay} style={{ marginTop: 16, padding: 14, borderRadius: 10, background: "var(--bg-primary)", border: "1px solid var(--border-medium)", display: "flex", flexDirection: "column", gap: 10 }}>
                    <div style={{ fontSize: 13, fontWeight: 600 }}>
                      Submit InstaPay Transfer — {instaPayPlan.toUpperCase()} ({billingCycle})
                    </div>
                    <input
                      type="text"
                      className="form-input"
                      placeholder="InstaPay Transaction Reference *"
                      value={instaPayRef}
                      onChange={(e) => setInstaPayRef(e.target.value)}
                      required
                    />
                    <input
                      type="text"
                      className="form-input"
                      placeholder="Your InstaPay handle or phone (optional)"
                      value={instaPaySender}
                      onChange={(e) => setInstaPaySender(e.target.value)}
                    />
                    <div style={{ display: "flex", gap: 8 }}>
                      <button type="submit" className="btn btn-primary btn-sm" disabled={Boolean(purchasingPlan)}>
                        {purchasingPlan ? "Submitting..." : "Submit for Verification"}
                      </button>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setInstaPayPlan(null)}>
                        Cancel
                      </button>
                    </div>
                  </form>
                )}
              </div>
            </div>

            <div className="dashboard-panel">
              <div className="dashboard-panel-header">
                <h3>Billing Address</h3>
              </div>
              <div className="dashboard-panel-body" style={{ padding: "var(--space-xl)" }}>
                {showAddressForm ? (
                  <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-sm)" }}>
                    <input type="text" className="form-input" placeholder="Street address" value={billingAddress.street} onChange={(e) => setBillingAddress({ ...billingAddress, street: e.target.value })} />
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "var(--space-sm)" }}>
                      <input type="text" className="form-input" placeholder="City" value={billingAddress.city} onChange={(e) => setBillingAddress({ ...billingAddress, city: e.target.value })} />
                      <input type="text" className="form-input" placeholder="State/Province" value={billingAddress.state} onChange={(e) => setBillingAddress({ ...billingAddress, state: e.target.value })} />
                    </div>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "var(--space-sm)" }}>
                      <input type="text" className="form-input" placeholder="Postal code" value={billingAddress.postal_code} onChange={(e) => setBillingAddress({ ...billingAddress, postal_code: e.target.value })} />
                      <input type="text" className="form-input" placeholder="Country" value={billingAddress.country} onChange={(e) => setBillingAddress({ ...billingAddress, country: e.target.value })} />
                    </div>
                    <div style={{ display: "flex", gap: "var(--space-sm)" }}>
                      <button className="btn btn-primary btn-sm" disabled={addressSaving} onClick={async () => {
                        setAddressSaving(true);
                        try {
                          const { data: { user } } = await supabase.auth.getUser();
                          await supabase.from('accounts').update({ billing_address: billingAddress }).eq('id', user.id);
                          setShowAddressForm(false);
                        } catch (err) { toast.error('Failed to save address'); }
                        finally { setAddressSaving(false); }
                      }}>{addressSaving ? 'Saving...' : 'Save Address'}</button>
                      <button className="btn btn-secondary btn-sm" onClick={() => setShowAddressForm(false)}>Cancel</button>
                    </div>
                  </div>
                ) : billingAddress.street ? (
                  <div>
                    <div style={{ fontWeight: 500, marginBottom: 4 }}>{billingAddress.street}</div>
                    <div style={{ color: "var(--text-secondary)", fontSize: "var(--font-size-sm)" }}>{billingAddress.city}, {billingAddress.state} {billingAddress.postal_code}</div>
                    <div style={{ color: "var(--text-secondary)", fontSize: "var(--font-size-sm)", marginBottom: "var(--space-md)" }}>{billingAddress.country}</div>
                    <button className="btn btn-secondary btn-sm" onClick={() => setShowAddressForm(true)}>Edit Address</button>
                  </div>
                ) : (
                  <div style={{ padding: "var(--space-xl)", border: "1px dashed var(--border-medium)", borderRadius: "var(--radius-md)", textAlign: "center", color: "var(--text-tertiary)" }}>
                    No billing address set.<br/>
                    <button className="btn btn-secondary btn-sm" style={{ marginTop: "var(--space-md)" }} onClick={() => setShowAddressForm(true)}>Add Address</button>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Invoice History */}
          {invoices.length > 0 && (
            <div className="dashboard-panel" style={{ marginBottom: "var(--space-2xl)" }}>
              <div className="dashboard-panel-header"><h3>Payment History</h3></div>
              <div className="dashboard-panel-body" style={{ padding: 0 }}>
                <table style={{ width: "100%", borderCollapse: "collapse" }}>
                  <thead>
                    <tr style={{ borderBottom: "1px solid var(--border)" }}>
                      <th style={{ padding: "12px 16px", textAlign: "left", fontSize: 12, fontWeight: 600, color: "var(--text-tertiary)" }}>Date</th>
                      <th style={{ padding: "12px 16px", textAlign: "left", fontSize: 12, fontWeight: 600, color: "var(--text-tertiary)" }}>Plan</th>
                      <th style={{ padding: "12px 16px", textAlign: "left", fontSize: 12, fontWeight: 600, color: "var(--text-tertiary)" }}>Amount</th>
                      <th style={{ padding: "12px 16px", textAlign: "left", fontSize: 12, fontWeight: 600, color: "var(--text-tertiary)" }}>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {invoices.map((inv) => (
                      <tr key={inv.id} style={{ borderBottom: "1px solid var(--border-subtle)" }}>
                        <td style={{ padding: "12px 16px", fontSize: 13 }}>{new Date(inv.created_at).toLocaleDateString()}</td>
                        <td style={{ padding: "12px 16px", fontSize: 13, textTransform: "capitalize" }}>{inv.plan_purchased}</td>
                        <td style={{ padding: "12px 16px", fontSize: 13 }}>{inv.amount} {inv.currency}</td>
                        <td style={{ padding: "12px 16px", fontSize: 13 }}>
                          <span className={`status-badge ${inv.status === 'success' ? 'completed' : inv.status === 'pending' ? 'pending' : 'cancelled'}`}>{inv.status}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </>
  );
}
