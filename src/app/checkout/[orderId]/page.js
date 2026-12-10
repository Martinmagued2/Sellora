"use client";

import { useState, useEffect } from "react";
import { useParams } from "next/navigation";
import { CheckCircle, XCircle, Loader2, Copy, Check, Smartphone, Banknote } from "lucide-react";

export default function CheckoutPage() {
  const params = useParams();
  const orderId = params?.orderId;

  const [order, setOrder] = useState(null);
  const [merchant, setMerchant] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [copiedField, setCopiedField] = useState(null);

  useEffect(() => {
    if (!orderId) return;
    let cancelled = false;
    fetch(`/api/orders/public-checkout?orderId=${encodeURIComponent(orderId)}`)
      .then((res) => res.json().then((data) => ({ ok: res.ok, data })))
      .then(({ ok, data }) => {
        if (cancelled) return;
        if (!ok) {
          setError(data.error || "Order not found");
        } else {
          setOrder(data.order);
          setMerchant(data.merchant);
        }
      })
      .catch(() => {
        if (!cancelled) setError("Could not load order details.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [orderId]);

  const copyText = (key, value) => {
    navigator.clipboard.writeText(value);
    setCopiedField(key);
    setTimeout(() => setCopiedField(null), 2000);
  };

  if (loading) {
    return (
      <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: "var(--bg-primary)", color: "var(--text-primary)" }}>
        <Loader2 size={28} className="spin" style={{ color: "var(--accent-primary)" }} />
      </div>
    );
  }

  if (error || !order) {
    return (
      <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: "var(--bg-primary)", color: "var(--text-primary)", padding: 20 }}>
        <div style={{ maxWidth: 420, width: "100%", background: "var(--bg-secondary)", border: "1px solid var(--border-subtle)", borderRadius: 12, padding: 28, textAlign: "center" }}>
          <XCircle size={36} style={{ color: "var(--accent-red)", margin: "0 auto 12px" }} />
          <h2 style={{ fontSize: 18, fontWeight: 600, marginBottom: 6 }}>Order unavailable</h2>
          <p style={{ fontSize: 13.5, color: "var(--text-tertiary)", margin: 0 }}>{error || "Order not found."}</p>
        </div>
      </div>
    );
  }

  const isPaid = order.payment_status === "paid";

  return (
    <div style={{ minHeight: "100vh", background: "var(--bg-primary)", color: "var(--text-primary)", padding: "40px 16px" }}>
      <div style={{ maxWidth: 480, margin: "0 auto", background: "var(--bg-secondary)", border: "1px solid var(--border-subtle)", borderRadius: 12, overflow: "hidden" }}>
        <div style={{ padding: "20px 24px", borderBottom: "1px solid var(--border-subtle)", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div>
            <div style={{ fontSize: 12, color: "var(--text-tertiary)" }}>{merchant?.business_name}</div>
            <h1 style={{ fontSize: 18, fontWeight: 600, margin: "2px 0 0" }}>Order {order.order_number}</h1>
          </div>
          <span style={{
            padding: "4px 10px",
            borderRadius: 6,
            fontSize: 12,
            fontWeight: 600,
            background: isPaid ? "rgba(16,185,129,0.12)" : "rgba(245,158,11,0.12)",
            color: isPaid ? "var(--accent-green)" : "var(--accent-orange)",
          }}>
            {isPaid ? "Paid" : order.payment_status === "pending_verification" ? "Verifying Receipt" : "Awaiting Payment"}
          </span>
        </div>

        <div style={{ padding: "20px 24px" }}>
          <div style={{ marginBottom: 18 }}>
            {(order.items || []).map((item, idx) => (
              <div key={idx} style={{ display: "flex", justifyContent: "space-between", padding: "8px 0", borderBottom: "1px solid var(--border-subtle)", fontSize: 13.5 }}>
                <span>{(item.quantity || item.qty || 1)}x {item.name}</span>
                <span style={{ fontVariantNumeric: "tabular-nums", fontWeight: 500 }}>
                  {(Number(item.price || 0) * (item.quantity || item.qty || 1)).toLocaleString()} {order.currency}
                </span>
              </div>
            ))}
            <div style={{ display: "flex", justifyContent: "space-between", paddingTop: 12, fontSize: 16, fontWeight: 600 }}>
              <span>Total</span>
              <span style={{ fontVariantNumeric: "tabular-nums" }}>{Number(order.total || 0).toLocaleString()} {order.currency}</span>
            </div>
          </div>

          {isPaid ? (
            <div style={{ padding: 16, borderRadius: 10, background: "rgba(16,185,129,0.08)", border: "1px solid rgba(16,185,129,0.25)", display: "flex", alignItems: "center", gap: 10 }}>
              <CheckCircle size={20} style={{ color: "var(--accent-green)", flexShrink: 0 }} />
              <div style={{ fontSize: 13 }}>Payment confirmed! Your order is being prepared.</div>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              {merchant?.instapay_handle && (
                <div style={{ padding: 14, borderRadius: 10, background: "var(--bg-primary)", border: "1px solid var(--border-subtle)" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5, fontWeight: 600, marginBottom: 6 }}>
                    <Smartphone size={14} style={{ color: "var(--accent-primary-light)" }} /> Pay via InstaPay
                  </div>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <code style={{ fontSize: 13, color: "var(--text-primary)" }}>{merchant.instapay_handle}</code>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => copyText("instapay", merchant.instapay_handle)}>
                      {copiedField === "instapay" ? <><Check size={13} /> Copied</> : <><Copy size={13} /> Copy</>}
                    </button>
                  </div>
                  <p style={{ fontSize: 12, color: "var(--text-tertiary)", margin: "8px 0 0" }}>
                    After transferring {Number(order.total || 0).toLocaleString()} {order.currency}, reply in chat with your transfer screenshot so the merchant can verify it.
                  </p>
                </div>
              )}

              {merchant?.wallet_number && (
                <div style={{ padding: 14, borderRadius: 10, background: "var(--bg-primary)", border: "1px solid var(--border-subtle)" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5, fontWeight: 600, marginBottom: 6 }}>
                    <Smartphone size={14} style={{ color: "var(--accent-green)" }} /> Pay via Mobile Wallet ({merchant.wallet_provider || "Vodafone Cash"})
                  </div>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <code style={{ fontSize: 13, color: "var(--text-primary)" }}>{merchant.wallet_number}</code>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => copyText("wallet", merchant.wallet_number)}>
                      {copiedField === "wallet" ? <><Check size={13} /> Copied</> : <><Copy size={13} /> Copy</>}
                    </button>
                  </div>
                </div>
              )}

              <div style={{ padding: 14, borderRadius: 10, background: "var(--bg-primary)", border: "1px solid var(--border-subtle)", display: "flex", alignItems: "flex-start", gap: 10 }}>
                <Banknote size={16} style={{ color: "var(--text-tertiary)", marginTop: 2, flexShrink: 0 }} />
                <div style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
                  <strong>Cash on Delivery (COD):</strong> Pay in cash when your order arrives. Confirm your address in chat to finalize dispatch.
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
