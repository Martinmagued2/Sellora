"use client";

import React from "react";
import Link from "next/link";
import Image from "next/image";
import { ArrowLeft } from "lucide-react";
import MarkdownProse from "../components/MarkdownProse";
import "../components/landing/landing.css";

const PRIVACY_MD = `At Sellora ("The Operating System for Social Commerce"), safeguarding your store's operational data and your customers' personal information is our highest priority. This Privacy Policy details how we collect, process, encrypt, and isolate information across our multi-channel platform.

### 1. Introduction & Scope
This policy applies to all merchants, store owners, team members, and buyers interacting with Sellora across Egypt, the Middle East and North Africa (MENA), the European Union, and globally. By connecting your social sales channels (Instagram DMs, Facebook Messenger, WhatsApp, Telegram, or Email) and e-commerce storefronts (Shopify), you entrust us with business data.

### 2. Information We Collect
We collect only the data required to run your social commerce operations:
- **Merchant Account Data:** Store name, owner email, phone number, business details, and team member role assignments.
- **Connected Channel Logs:** Incoming and outgoing message content from Instagram DMs, Facebook Messenger, WhatsApp, Telegram, and Email for intent recognition, dialect processing, and replying.
- **E-Commerce Transaction Data:** Product catalogs, SKUs, inventory counts, order values, customer names, delivery addresses, and shipping statuses.
- **Payment Verification Metadata:** Transfer references and customer-submitted payment screenshots (for InstaPay or mobile wallet verification), plus Stripe subscription metadata. **We never collect or store raw credit card numbers or bank PINs.**

### 3. How We Use Your Information
Your data is used exclusively to operate your store workflows:
- Generating fast, dialect-accurate AI replies to customer inquiries across connected channels.
- Syncing product catalog and inventory data with your Sellora or Shopify store.
- Running AI-assisted OCR on customer payment screenshots so merchants can verify InstaPay or mobile wallet transfers with one click.
- Syncing shipment tracking via AfterShip (when configured by the merchant) and sending order updates to buyers.
- Generating revenue, conversation, and customer analytics for your workspace dashboard.

### 4. Row-Level Security (RLS) & Strict Data Isolation
Sellora enforces tenant isolation using Supabase Server-Side Row-Level Security (RLS) policies. Database records, orders, customer profiles, and chat threads are scoped to your unique workspace \`account_id\`.

### 5. Third-Party Integrations & Gateways
Sellora transmits operational payloads only to the third-party integrations you enable:
- **Meta Cloud APIs (Instagram, Messenger, WhatsApp):** Message routing adheres to Meta's platform encryption and privacy rules.
- **Telegram Bot API & Email:** Delivers messages for connected Telegram bots and inbound email addresses.
- **Shopify Cloud:** Catalog sync and order synchronization via OAuth 2.0.
- **Stripe:** Subscription billing and payment portal processing.
- **AfterShip (Optional):** Live shipment tracking lookups when you configure your AfterShip API key.

### 6. Data Retention & Deletion
You maintain ownership and control over your workspace data:
- **How to Request Deletion:** Merchants, account owners, team members, and individuals whose personal data is processed through connected sales channels may request deletion by emailing [support@sellorachat.com](mailto:support@sellorachat.com). Full instructions are available on our Data Deletion Instructions page (/data-deletion).
- **Scope & Verification:** Before processing any deletion request, we verify the requester's identity and account ownership. Once verified, eligible active workspace data is deleted from our operational systems within a reasonable timeframe.
- **Legal Retention & Backups:** Certain limited records (such as billing records and append-only security audit logs) may be retained where required by law or accounting obligations. Infrastructure backups expire automatically according to our database provider's retention schedule.
- **Revoking Access:** You can disconnect channels (WhatsApp, Instagram, Facebook Messenger, Telegram, Email, or Shopify) at any time from Sellora Settings or directly through Meta Business Integrations settings.

### 7. Encryption & Account Security
- **Encryption at Rest:** Connected channel tokens are encrypted using AES-256-GCM before storage, and database infrastructure encrypts data at rest.
- **Encryption in Transit:** All API traffic, webhook transmissions, and dashboard communications use HTTPS/TLS.
- **Two-Factor Authentication (2FA):** Optional server-side TOTP 2FA is available to protect merchant accounts across both dashboard pages and API endpoints.

### 8. Cookies & Local Storage
Sellora uses essential cookies and browser local storage strictly for authentication sessions, per-session 2FA verification, CSRF protection, and UI preferences (\`en\`, \`ar\`, or \`fr\` language and \`light\`/\`dark\` theme).

### 9. Your Rights & Data Portability
You can export your customer CRM, order logs, and workspace data in CSV or JSON formats, revoke connected channel access at any time, and inspect workspace security audit logs.

### 10. Contacting Our Data Protection Office
If you have questions regarding data privacy or compliance, contact us at:
- **Email:** [support@sellorachat.com](mailto:support@sellorachat.com)
- **Data Deletion Instructions:** https://www.sellorachat.com/data-deletion
- **Location:** Cairo, Arab Republic of Egypt`;

export default function Page() {
  return (
    <div style={{ background: "#08080a", color: "#fff", minHeight: "100vh", fontFamily: "'Inter', sans-serif" }}>
      <header style={{ borderBottom: "1px solid rgba(255,255,255,0.08)", background: "rgba(8,8,10,0.8)", backdropFilter: "blur(16px)", position: "sticky", top: 0, zIndex: 100 }}>
        <div className="landing-container" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", height: "72px" }}>
          <Link href="/" style={{ display: "flex", alignItems: "center", gap: "10px", color: "#fff", textDecoration: "none", fontWeight: 800, fontSize: "18px" }}>
            <Image src="/logo.png" alt="Sellora" width={32} height={32} style={{ width: 32, height: 32, borderRadius: 8 }} />
            <span>Sellora</span>
          </Link>
          <div style={{ display: "flex", alignItems: "center", gap: "20px" }}>
            <Link href="/data-deletion" style={{ color: "#94a3b8", textDecoration: "none", fontSize: "14px" }}>
              Data Deletion
            </Link>
            <Link href="/" style={{ color: "#94a3b8", textDecoration: "none", fontSize: "14px", display: "flex", alignItems: "center", gap: "6px" }}>
              <ArrowLeft size={16} /> Back to Home
            </Link>
          </div>
        </div>
      </header>

      <main className="landing-container" style={{ padding: "80px 24px" }}>
        <div style={{ maxWidth: "860px", margin: "0 auto" }}>
          <span className="designer-badge" style={{ marginBottom: "16px" }}>
            <span className="dot" /> MENA &amp; GLOBAL E-COMMERCE PRIVACY STANDARDS
          </span>
          <h1 style={{ fontSize: "38px", fontWeight: 900, margin: "0 0 24px", color: "#fff" }}>
            Privacy Policy &amp; Data Protection
          </h1>
          <div className="designer-card" style={{ padding: "44px" }}>
            <MarkdownProse content={PRIVACY_MD} />
          </div>
          <div style={{ marginTop: "24px", padding: "18px 22px", borderRadius: "12px", background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.08)", display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "12px", fontSize: "14px", color: "#cbd5e1" }}>
            <span>Need to request deletion of your personal data or revoke connected channel access?</span>
            <Link href="/data-deletion" style={{ color: "#818cf8", textDecoration: "underline", fontWeight: 600 }}>
              View Data Deletion Instructions →
            </Link>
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
