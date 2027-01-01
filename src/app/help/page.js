"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import { Search, MessageCircle, ChevronRight, ArrowLeft } from "lucide-react";

const PUBLIC_HELP_ARTICLES = [
  {
    id: "channels",
    category: "Getting Started",
    question: "Which sales channels can I connect to Sellora?",
    answer:
      "Sellora unifies 5 channels in one workspace: WhatsApp Business API, Instagram Business DMs, Facebook Messenger, Telegram Bots, and inbound Email. Go to Dashboard → Settings → Channels to connect each channel.",
  },
  {
    id: "instagram",
    category: "Channels",
    question: "How do I connect Instagram Business DMs?",
    answer:
      "In Dashboard → Settings → Channels, click Connect Instagram and follow Meta's Unified Login flow. Make sure your Instagram account is switched to a Business or Creator account and messaging access is enabled.",
  },
  {
    id: "payments",
    category: "Orders & Payments",
    question: "How do InstaPay, Vodafone Cash, and COD orders work?",
    answer:
      "Configure your InstaPay handle and mobile wallet number in Dashboard → Settings → Commerce Controls. When customers share a payment screenshot in chat, Sellora runs AI OCR to extract the amount and reference and queues the order for your one-click approval in Orders.",
  },
  {
    id: "shipping",
    category: "Fulfillment",
    question: "How do I track shipments and print packing slips?",
    answer:
      "Connect your AfterShip API key in Dashboard → Shipping to receive live carrier tracking updates for your tracking numbers. You can also generate printable packing slips and shipping labels from any order.",
  },
  {
    id: "2fa",
    category: "Security",
    question: "How do I enable Two-Factor Authentication (2FA)?",
    answer:
      "Go to Dashboard → Settings → Security to enable optional TOTP Two-Factor Authentication using Google Authenticator, Authy, or 1Password. Once enabled, both dashboard pages and API endpoints require per-session 2FA verification.",
  },
  {
    id: "billing",
    category: "Billing",
    question: "How does the 14-day free trial and subscription upgrade work?",
    answer:
      "Every new Sellora account starts with a 14-day free trial with no credit card required. You can upgrade to Starter, Professional, or Business anytime in Dashboard → Billing via Stripe or verified InstaPay transfer.",
  },
];

export default function HelpPage() {
  const [faqs, setFaqs] = useState(PUBLIC_HELP_ARTICLES);
  const [search, setSearch] = useState("");
  const [selectedFaq, setSelectedFaq] = useState(null);

  useEffect(() => {
    // If the visitor is a logged-in merchant, also append their workspace FAQs
    fetch("/api/faqs")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.faqs?.length > 0) {
          setFaqs([...PUBLIC_HELP_ARTICLES, ...d.faqs]);
        }
      })
      .catch(() => {});
  }, []);

  const filtered = faqs.filter((f) => {
    if (!search) return true;
    const q = search.toLowerCase();
    return (f.question || "").toLowerCase().includes(q) || (f.answer || "").toLowerCase().includes(q);
  });

  return (
    <div style={{ minHeight: "100vh", background: "#0a0b0f", color: "#fff", fontFamily: "Inter, system-ui, sans-serif" }}>
      <div style={{ maxWidth: 800, margin: "0 auto", padding: "60px 20px" }}>
        {/* Logo */}
        <div style={{ textAlign: "center", marginBottom: 40 }}>
          <Link href="/">
            <img src="/logo.png" alt="Sellora" style={{ width: 48, height: 48, borderRadius: 12, marginBottom: 16 }} />
          </Link>
          <h1 style={{ fontSize: 32, fontWeight: 800, margin: 0 }}>Help Center</h1>
          <p style={{ color: "rgba(255,255,255,0.6)", fontSize: 14, marginTop: 8 }}>Answers for setting up and running your Sellora workspace</p>
        </div>

        {/* Search */}
        <div style={{ position: "relative", marginBottom: 32 }}>
          <Search size={18} color="rgba(255,255,255,0.4)" style={{ position: "absolute", left: 16, top: "50%", transform: "translateY(-50%)" }} />
          <input
            type="text"
            placeholder="Search help articles..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{
              width: "100%", padding: "14px 16px 14px 44px",
              background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.1)",
              borderRadius: 12, color: "#fff", fontSize: 15, outline: "none",
            }}
          />
        </div>

        {/* FAQ list / detail */}
        {selectedFaq ? (
          <div style={{ background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.08)", borderRadius: 16, padding: 28 }}>
            <button onClick={() => setSelectedFaq(null)} style={{ background: "transparent", border: "none", color: "rgba(255,255,255,0.6)", cursor: "pointer", display: "flex", alignItems: "center", gap: 6, marginBottom: 20, fontSize: 14 }}>
              <ArrowLeft size={16} /> Back to all articles
            </button>
            <h2 style={{ fontSize: 22, fontWeight: 700, marginBottom: 16 }}>{selectedFaq.question}</h2>
            <p style={{ color: "rgba(255,255,255,0.75)", fontSize: 15, lineHeight: 1.75 }}>{selectedFaq.answer}</p>
          </div>
        ) : filtered.length === 0 ? (
          <div style={{ textAlign: "center", padding: 60, color: "rgba(255,255,255,0.4)" }}>
            <MessageCircle size={48} style={{ margin: "0 auto 16px", opacity: 0.3 }} />
            <p>No articles match your search.</p>
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {filtered.map((faq) => (
              <button
                key={faq.id}
                onClick={() => setSelectedFaq(faq)}
                style={{
                  display: "flex", alignItems: "center", justifyContent: "space-between",
                  padding: "16px 20px", background: "rgba(255,255,255,0.03)",
                  border: "1px solid rgba(255,255,255,0.06)", borderRadius: 12,
                  cursor: "pointer", textAlign: "left", color: "#fff", transition: "all 0.15s ease",
                }}
              >
                <span style={{ fontSize: 15, fontWeight: 600 }}>{faq.question}</span>
                <ChevronRight size={18} color="rgba(255,255,255,0.3)" />
              </button>
            ))}
          </div>
        )}

        {/* Footer */}
        <div style={{ marginTop: 60, paddingTop: 24, borderTop: "1px solid rgba(255,255,255,0.06)", textAlign: "center" }}>
          <p style={{ color: "rgba(255,255,255,0.5)", fontSize: 13 }}>
            Need more help? Email <a href="mailto:support@sellorachat.com" style={{ color: "#7E88F5" }}>support@sellorachat.com</a> or check the <Link href="/setup-guide" style={{ color: "#7E88F5" }}>Setup Guide</Link>.
          </p>
          <p style={{ color: "rgba(255,255,255,0.3)", fontSize: 12, marginTop: 8 }}>
            <Link href="/" style={{ color: "rgba(255,255,255,0.4)", textDecoration: "none" }}>← Back to Sellora</Link>
          </p>
        </div>
      </div>
    </div>
  );
}
