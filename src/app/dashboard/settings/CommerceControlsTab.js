"use client";

import { CreditCard, Truck, Bot, ShieldCheck, Globe } from "lucide-react";

/**
 * Business Owner Control Center — Commerce, Payments, Shipping & AI Behavior
 *
 * Persists via PATCH /api/account (which validates fields and invalidates the
 * AI SharedBusinessContext cache immediately).
 */
export default function CommerceControlsTab({ account, updateField }) {
  const settings = account.settings && typeof account.settings === "object" ? account.settings : {};

  const updateSetting = (key, value) => {
    updateField("settings", { ...settings, [key]: value });
  };

  const codEnabled = settings.cod_enabled !== false;
  const aiAutoConfirmCod = settings.ai_auto_confirm_cod !== false;
  const instapayEnabled = settings.instapay_enabled !== false;
  const walletEnabled = settings.wallet_enabled !== false;
  const aiFrancoEnabled = settings.ai_franco_enabled !== false;
  const paymentVerificationMode = settings.payment_verification_mode || "human_approval";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-lg)" }}>
      {/* Payment Methods & Rules */}
      <div className="dashboard-panel">
        <div className="dashboard-panel-header">
          <h3 style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <CreditCard size={17} /> Payment Methods &amp; Verification Rules
          </h3>
        </div>
        <div className="dashboard-panel-body" style={{ padding: "var(--space-xl)", display: "flex", flexDirection: "column", gap: "var(--space-lg)" }}>
          <p style={{ fontSize: "var(--font-size-sm)", color: "var(--text-secondary)", margin: 0 }}>
            Sellora AI strictly enforces these rules when creating orders and explaining payment instructions to customers.
          </p>

          {/* Cash on Delivery */}
          <div style={{ padding: "var(--space-md)", borderRadius: "var(--radius-md)", background: "var(--bg-glass)", border: "1px solid var(--border-subtle)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
              <div>
                <div style={{ fontWeight: 600, fontSize: "var(--font-size-sm)" }}>Cash on Delivery (COD)</div>
                <div style={{ fontSize: "var(--font-size-xs)", color: "var(--text-tertiary)" }}>
                  Allow customers to place COD orders via AI chat and checkout links.
                </div>
              </div>
              <label className="toggle-switch">
                <input
                  type="checkbox"
                  checked={codEnabled}
                  onChange={(e) => updateSetting("cod_enabled", e.target.checked)}
                />
                <span className="toggle-slider" />
              </label>
            </div>
            {codEnabled && (
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginTop: 12, paddingTop: 12, borderTop: "1px solid var(--border-subtle)" }}>
                <div>
                  <div style={{ fontWeight: 500, fontSize: "var(--font-size-sm)" }}>Auto-confirm COD orders on customer confirmation</div>
                  <div style={{ fontSize: "var(--font-size-xs)", color: "var(--text-tertiary)" }}>
                    When disabled, COD orders are created as Pending until a human confirms them.
                  </div>
                </div>
                <label className="toggle-switch">
                  <input
                    type="checkbox"
                    checked={aiAutoConfirmCod}
                    onChange={(e) => updateSetting("ai_auto_confirm_cod", e.target.checked)}
                  />
                  <span className="toggle-slider" />
                </label>
              </div>
            )}
          </div>

          {/* InstaPay */}
          <div style={{ padding: "var(--space-md)", borderRadius: "var(--radius-md)", background: "var(--bg-glass)", border: "1px solid var(--border-subtle)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginBottom: instapayEnabled ? 12 : 0 }}>
              <div>
                <div style={{ fontWeight: 600, fontSize: "var(--font-size-sm)" }}>InstaPay</div>
                <div style={{ fontSize: "var(--font-size-xs)", color: "var(--text-tertiary)" }}>
                  Accept Egyptian InstaPay transfers with screenshot verification.
                </div>
              </div>
              <label className="toggle-switch">
                <input
                  type="checkbox"
                  checked={instapayEnabled}
                  onChange={(e) => updateSetting("instapay_enabled", e.target.checked)}
                />
                <span className="toggle-slider" />
              </label>
            </div>
            {instapayEnabled && (
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "var(--space-md)" }}>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label className="form-label">InstaPay Handle / IPA</label>
                  <input
                    type="text"
                    className="form-input"
                    placeholder="yourstore@instapay"
                    value={account.instapay_handle || ""}
                    onChange={(e) => updateField("instapay_handle", e.target.value)}
                  />
                </div>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label className="form-label">Account Holder Name</label>
                  <input
                    type="text"
                    className="form-input"
                    placeholder="Name shown on InstaPay transfer"
                    value={settings.instapay_account_name || ""}
                    onChange={(e) => updateSetting("instapay_account_name", e.target.value)}
                  />
                </div>
              </div>
            )}
          </div>

          {/* Mobile Wallet */}
          <div style={{ padding: "var(--space-md)", borderRadius: "var(--radius-md)", background: "var(--bg-glass)", border: "1px solid var(--border-subtle)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginBottom: walletEnabled ? 12 : 0 }}>
              <div>
                <div style={{ fontWeight: 600, fontSize: "var(--font-size-sm)" }}>Mobile Wallet (Vodafone Cash / Orange / Etisalat)</div>
                <div style={{ fontSize: "var(--font-size-xs)", color: "var(--text-tertiary)" }}>
                  Accept Egyptian mobile wallet transfers with proof verification.
                </div>
              </div>
              <label className="toggle-switch">
                <input
                  type="checkbox"
                  checked={walletEnabled}
                  onChange={(e) => updateSetting("wallet_enabled", e.target.checked)}
                />
                <span className="toggle-slider" />
              </label>
            </div>
            {walletEnabled && (
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "var(--space-md)" }}>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label className="form-label">Wallet Provider</label>
                  <select
                    className="form-input"
                    value={account.wallet_provider || "Vodafone Cash"}
                    onChange={(e) => updateField("wallet_provider", e.target.value)}
                  >
                    <option value="Vodafone Cash">Vodafone Cash</option>
                    <option value="Orange Cash">Orange Cash</option>
                    <option value="Etisalat Cash">Etisalat Cash</option>
                    <option value="WE Pay">WE Pay</option>
                  </select>
                </div>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label className="form-label">Wallet Phone Number</label>
                  <input
                    type="tel"
                    className="form-input"
                    placeholder="010XXXXXXXX"
                    value={account.wallet_number || ""}
                    onChange={(e) => updateField("wallet_number", e.target.value)}
                  />
                </div>
              </div>
            )}
          </div>

          {/* Verification Policy & Custom Instructions */}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "var(--space-md)" }}>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <ShieldCheck size={14} /> Electronic Payment Verification Mode
              </label>
              <select
                className="form-input"
                value={paymentVerificationMode}
                onChange={(e) => updateSetting("payment_verification_mode", e.target.value)}
              >
                <option value="human_approval">Manual Merchant Approval Required (Recommended)</option>
                <option value="ocr_assisted_human_approval">OCR Extraction + Merchant Approval Required</option>
              </select>
              <p style={{ fontSize: "var(--font-size-xs)", color: "var(--text-tertiary)", marginTop: 6 }}>
                Screenshots always move orders to Pending Verification and never auto-mark Paid without your approval.
              </p>
            </div>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label">Custom Payment Instructions (Optional)</label>
              <textarea
                className="form-input form-textarea"
                rows={3}
                placeholder="e.g., Send transfer screenshot here with your order number to confirm."
                value={settings.payment_instructions || ""}
                onChange={(e) => updateSetting("payment_instructions", e.target.value)}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Shipping Fee Rules */}
      <div className="dashboard-panel">
        <div className="dashboard-panel-header">
          <h3 style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Truck size={17} /> Shipping &amp; Delivery Rules
          </h3>
        </div>
        <div className="dashboard-panel-body" style={{ padding: "var(--space-xl)" }}>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "var(--space-lg)" }}>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label">Standard Shipping Fee ({account.currency || "EGP"})</label>
              <input
                type="number"
                min="0"
                step="1"
                className="form-input"
                placeholder="0"
                value={settings.shipping_fee ?? ""}
                onChange={(e) => updateSetting("shipping_fee", e.target.value === "" ? 0 : Number(e.target.value))}
              />
              <p style={{ fontSize: "var(--font-size-xs)", color: "var(--text-tertiary)", marginTop: 6 }}>
                Automatically applied by Sellora AI when calculating order totals.
              </p>
            </div>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label">Free Shipping Threshold ({account.currency || "EGP"})</label>
              <input
                type="number"
                min="0"
                step="1"
                className="form-input"
                placeholder="Leave 0 for none"
                value={settings.free_shipping_threshold ?? ""}
                onChange={(e) =>
                  updateSetting("free_shipping_threshold", e.target.value === "" ? 0 : Number(e.target.value))
                }
              />
              <p style={{ fontSize: "var(--font-size-xs)", color: "var(--text-tertiary)", marginTop: 6 }}>
                Orders at or above this subtotal qualify for free shipping.
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* AI Behavior, Language & Guardrails */}
      <div className="dashboard-panel">
        <div className="dashboard-panel-header">
          <h3 style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Bot size={17} /> AI Behavior, Language &amp; Approval Guardrails
          </h3>
        </div>
        <div className="dashboard-panel-body" style={{ padding: "var(--space-xl)", display: "flex", flexDirection: "column", gap: "var(--space-lg)" }}>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "var(--space-lg)" }}>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <Globe size={14} /> Preferred AI Dialect / Tone
              </label>
              <select
                className="form-input"
                value={account.ai_dialect || "egyptian"}
                onChange={(e) => updateField("ai_dialect", e.target.value)}
              >
                <option value="egyptian">Egyptian Arabic (Natural &amp; Warm)</option>
                <option value="msa">Modern Standard Arabic (Formal)</option>
                <option value="gulf">Gulf Arabic</option>
                <option value="levantine">Levantine Arabic</option>
                <option value="english">English First</option>
              </select>
            </div>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label">AI Approval Queue Confidence Threshold (%)</label>
              <input
                type="number"
                min="0"
                max="100"
                className="form-input"
                value={account.ai_confidence_threshold ?? 0}
                onChange={(e) => updateField("ai_confidence_threshold", Math.max(0, Math.min(100, Number(e.target.value) || 0)))}
              />
              <p style={{ fontSize: "var(--font-size-xs)", color: "var(--text-tertiary)", marginTop: 6 }}>
                0 = auto-send all replies. Replies scoring below this threshold pause for human approval.
              </p>
            </div>
          </div>

          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "var(--space-md)", borderRadius: "var(--radius-md)", background: "var(--bg-glass)", border: "1px solid var(--border-subtle)" }}>
            <div>
              <div style={{ fontWeight: 600, fontSize: "var(--font-size-sm)" }}>Franco-Arabic Language Understanding</div>
              <div style={{ fontSize: "var(--font-size-xs)", color: "var(--text-tertiary)" }}>
                Understand &amp; respond naturally to Egyptian Franco-Arabic messages (e.g., &ldquo;bekam da?&rdquo;, &ldquo;ma2as medium&rdquo;).
              </div>
            </div>
            <label className="toggle-switch">
              <input
                type="checkbox"
                checked={aiFrancoEnabled}
                onChange={(e) => updateSetting("ai_franco_enabled", e.target.checked)}
              />
              <span className="toggle-slider" />
            </label>
          </div>

          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "var(--space-md)", borderRadius: "var(--radius-md)", background: "var(--bg-glass)", border: "1px solid var(--border-subtle)" }}>
            <div>
              <div style={{ fontWeight: 600, fontSize: "var(--font-size-sm)" }}>After-Hours Auto-Pilot</div>
              <div style={{ fontSize: "var(--font-size-xs)", color: "var(--text-tertiary)" }}>
                Let Sellora AI automatically handle inquiries outside configured business hours.
              </div>
            </div>
            <label className="toggle-switch">
              <input
                type="checkbox"
                checked={Boolean(account.after_hours_auto_pilot)}
                onChange={(e) => updateField("after_hours_auto_pilot", e.target.checked)}
              />
              <span className="toggle-slider" />
            </label>
          </div>
        </div>
      </div>
    </div>
  );
}
