"use client";

import React from "react";
import Link from "next/link";
import Image from "next/image";
import { ArrowLeft } from "lucide-react";
import MarkdownProse from "../components/MarkdownProse";
import "../components/landing/landing.css";

const TERMS_MD = `Welcome to Sellora ("The Operating System for Social Commerce"). These Terms and Conditions constitute a binding agreement between your business ("Merchant", "Store Owner", or "You") and Sellora governing your access to and use of our web application, AI workflows, and integrations.

### 1. Acceptance of Terms & Platform License
By creating a Sellora account, connecting your sales channels (Instagram DMs, Facebook Messenger, WhatsApp, Telegram, Email), or using our order management workflows, you agree to these Terms. Sellora grants you a revocable, non-exclusive, non-transferable license to use our platform to operate your social commerce store.

### 2. Merchant Account Registration & Security
To access Sellora, you must register with valid business credentials. You agree to:
- Provide accurate store information, email addresses, and contact details.
- Maintain the confidentiality of your credentials and optionally enable Two-Factor Authentication (TOTP 2FA) in Settings for enhanced protection.
- Assume responsibility for activities, order confirmations, and customer communications executed under your account or by your invited team members.

### 3. Multi-Channel Social Commerce Rules
Sellora centralizes customer conversations across WhatsApp, Instagram, Facebook Messenger, Telegram, and Email. You agree to follow the terms of each underlying platform:
- **Meta & Channel Policies:** You agree not to use Sellora for spamming, unsolicited promotional broadcasts without consent, or prohibited goods.
- **Merchant Responsibilities:** You remain solely responsible for the legality, pricing accuracy, payment confirmation, and fulfillment of products sold through your channels.

### 4. Storefront & Payment Processing
- **Shopify Synchronization:** When connected, you authorize Sellora to read product catalogs and sync order/inventory records with your Shopify store.
- **Payments (InstaPay, Vodafone Cash, COD & Stripe):** For customer store orders, Sellora helps share your configured payment instructions and run AI-assisted OCR on transfer proofs before your confirmation. Sellora is not a bank or money transmitter; all settlements occur directly between you and your customers or payment provider. For SaaS subscriptions, Stripe or verified InstaPay transfer is supported.

### 5. Artificial Intelligence & Supervision
Sellora provides AI sales and support assistance configured by your workspace catalog, FAQs, and policies. While AI handles routine replies, you are responsible for reviewing escalated threads, verifying payment proofs, and maintaining accurate catalog and policy data.

### 6. Subscriptions, Billing, Free Trial & Cancellation
- **14-Day Free Trial:** Every new store receives a 14-day free trial with no credit card required.
- **Billing Cycles:** Subscriptions are billed monthly or annually (20% annual discount) via Stripe or verified InstaPay transfer.
- **Cancellation:** You may cancel your subscription at any time from Dashboard → Billing. Access continues until the end of the current billing period.

### 7. Service Availability
We work to maintain high availability across our cloud infrastructure and webhooks, though availability also depends on upstream third-party providers (Meta APIs, Telegram, Shopify, AfterShip, and cloud hosting).

### 8. Intellectual Property
- **Sellora IP:** All Sellora software, designs, and brand assets remain the property of Sellora.
- **Merchant IP:** You retain 100% ownership of your brand, product photos, customer lists, and catalog data.

### 9. Limitation of Liability
To the maximum extent permitted by applicable law, Sellora shall not be liable for indirect, incidental, special, or consequential damages, including losses caused by third-party platform outages or shipping carrier delays. Our total liability shall not exceed the subscription fees paid by you to Sellora in the three (3) months preceding the event.

### 10. Governing Law & Contact
These Terms are governed by the laws of the Arab Republic of Egypt. For questions, contact [support@sellorachat.com](mailto:support@sellorachat.com).`;

export default function Page() {
  return (
    <div style={{ background: "#08080a", color: "#fff", minHeight: "100vh", fontFamily: "'Inter', sans-serif" }}>
      <header style={{ borderBottom: "1px solid rgba(255,255,255,0.08)", background: "rgba(8,8,10,0.8)", backdropFilter: "blur(16px)", position: "sticky", top: 0, zIndex: 100 }}>
        <div className="landing-container" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", height: "72px" }}>
          <Link href="/" style={{ display: "flex", alignItems: "center", gap: "10px", color: "#fff", textDecoration: "none", fontWeight: 800, fontSize: "18px" }}>
            <Image src="/logo.png" alt="Sellora" width={32} height={32} style={{ width: 32, height: 32, borderRadius: 8 }} />
            <span>Sellora</span>
          </Link>
          <Link href="/" style={{ color: "#94a3b8", textDecoration: "none", fontSize: "14px", display: "flex", alignItems: "center", gap: "6px" }}>
            <ArrowLeft size={16} /> Back to Home
          </Link>
        </div>
      </header>

      <main className="landing-container" style={{ padding: "80px 24px" }}>
        <div style={{ maxWidth: "860px", margin: "0 auto" }}>
          <span className="designer-badge" style={{ marginBottom: "16px" }}>
            <span className="dot" /> MERCHANT OPERATING SYSTEM LICENSE
          </span>
          <h1 style={{ fontSize: "38px", fontWeight: 900, margin: "0 0 24px", color: "#fff" }}>
            Terms &amp; Conditions of Service
          </h1>
          <div className="designer-card" style={{ padding: "44px" }}>
            <MarkdownProse content={TERMS_MD} />
          </div>
          <div style={{ marginTop: "40px", textAlign: "center", display: "flex", justifyContent: "center", gap: "16px", flexWrap: "wrap" }}>
            <Link href="/signup" className="btn-designer-primary" style={{ textDecoration: "none" }}>
              Start 14-Day Free Trial →
            </Link>
            <Link href="/" className="btn-designer-secondary" style={{ textDecoration: "none" }}>
              Return to Homepage
            </Link>
          </div>
        </div>
      </main>
    </div>
  );
}
