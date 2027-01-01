"use client";

import React from "react";
import Link from "next/link";
import Image from "next/image";
import { ArrowLeft } from "lucide-react";
import MarkdownProse from "../components/MarkdownProse";
import "../components/landing/landing.css";

const GDPR_MD = `Sellora is designed to support data protection compliance under the European General Data Protection Regulation (GDPR) and regional MENA privacy legislation, including Egypt's Data Protection Law No. 151 of 2020.

### 1. Right to Access & Data Portability
As a merchant using Sellora, you retain visibility into your operational records. You can export your customer CRM, order logs, and conversation data in standard CSV or JSON formats from your workspace settings.

### 2. Right to Erasure ("Right to be Forgotten")
You can request permanent deletion of your store account, team seats, and associated customer CRM data via our [Data Deletion Instructions](/data-deletion) page or by emailing [support@sellorachat.com](mailto:support@sellorachat.com). Once verified, eligible active workspace records are removed from our operational databases within 30 days.

### 3. Infrastructure & Data Processors
We rely on established cloud infrastructure providers (Vercel, Supabase, Meta Cloud API, Stripe, and Resend) with TLS encryption in transit and strict tenant Row-Level Security (RLS) isolation.`;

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
            <span className="dot" /> EUROPEAN &amp; REGIONAL COMPLIANCE
          </span>
          <h1 style={{ fontSize: "38px", fontWeight: 900, margin: "0 0 24px", color: "#fff" }}>
            GDPR &amp; MENA Data Protection
          </h1>
          <div className="designer-card" style={{ padding: "44px" }}>
            <MarkdownProse content={GDPR_MD} />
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
