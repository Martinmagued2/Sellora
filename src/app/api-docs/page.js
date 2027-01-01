"use client";

import React from "react";
import Link from "next/link";
import Image from "next/image";
import { ArrowLeft } from "lucide-react";
import MarkdownProse from "../components/MarkdownProse";
import "../components/landing/landing.css";

const API_DOCS_MD = `Sellora provides outbound webhooks and embeddable storefront widgets so merchants and developers can connect their social commerce workspace to external tools.

### 1. Outbound Webhook Subscriptions
Configure HTTP webhook endpoints directly from **Dashboard → Webhooks** to receive signed JSON payloads for workspace events:
- \`order.created\` & \`order.updated\`
- \`conversation.created\` & \`conversation.escalated\`
- \`customer.created\`

### 2. Embeddable Website Chat Widget
Embed Sellora's AI assistant on any website using the snippet provided in **Dashboard → Settings**. Conversations started on your website sync directly into your Sellora Unified Inbox.

### 3. Developer Support
For integration questions or custom webhook onboarding, email our engineering team at **[support@sellorachat.com](mailto:support@sellorachat.com)**.`;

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
            <span className="dot" /> WEBHOOKS &amp; WIDGET INTEGRATIONS
          </span>
          <h1 style={{ fontSize: "38px", fontWeight: 900, margin: "0 0 24px", color: "#fff" }}>
            Sellora Developer Documentation
          </h1>
          <div className="designer-card" style={{ padding: "44px" }}>
            <MarkdownProse content={API_DOCS_MD} />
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
