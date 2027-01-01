"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { ShieldCheck, Code2, Server, Lock, Sparkles, ArrowRight, HeartHandshake, CheckCircle2, MessageSquareQuote, Terminal, Star, PenSquare } from "lucide-react";
import Image from "next/image";
import { useLanguage } from "@/lib/i18n/LanguageContext";
import "./landing.css";

const TRUST_DICT = {
  en: {
    badge: "Verified Business Reviews & Transparency",
    title1: "Built for Modern Social Commerce.",
    title2: "Backed by Zero BS.",
    subtitle: "We believe trust is earned through transparency and real merchant feedback—not fake testimonials, fabricated follower counts, or inflated statistics.",
    emptyTitle: "Real Merchant Reviews — Verified Businesses Only",
    emptyDesc: "We refuse to publish fabricated quotes or fake star ratings. As verified businesses use Sellora across Egypt and MENA, their real approved reviews appear right here. Already running your store on Sellora? Share your honest experience.",
    writeReviewBtn: "Leave a Business Review",
    joinBtn: "Start 14-Day Free Trial",
    reviewsTitle: "What Verified Businesses Say",
    verifiedLabel: "Verified Merchant",
    storyBadge: "THE FOUNDER & BUILDER STORY",
    storyTitle: "Why We Built Sellora",
    storyP1: "As software engineers and e-commerce builders in Egypt and MENA, we watched local sellers and brand owners struggle with a daily operational nightmare: juggling dozens of unread WhatsApp and Instagram threads, copying product prices until 2 AM, and losing orders while tracking transfers and stock across disconnected chats.",
    storyP2: "We realized that basic chatbots only added to the noise. We built Sellora to be a unified operating system for social commerce—connecting 5 messaging channels, live catalog & Shopify inventory, AI-assisted payment proof OCR with 1-click merchant approval, and AfterShip tracking in one calm workspace.",
    techBadge: "TECHNICAL TRANSPARENCY & SECURITY",
    techTitle: "Infrastructure Built for Real Workspaces",
    t1Title: "Modern Serverless Architecture",
    t1Desc: "Engineered with Next.js and Supabase for fast page loads, real-time inbox sync, and reliable multi-channel operations.",
    t2Title: "Supabase RLS & Optional 2FA",
    t2Desc: "Strict Row-Level Security policies isolate every merchant workspace, backed by optional per-session TOTP two-factor authentication.",
    t3Title: "Verified Cloud APIs & Webhooks",
    t3Desc: "HMAC-verified webhooks for Meta (WhatsApp, Instagram, Messenger), Telegram, Email, Shopify, and Stripe keep integrations secure.",
    t4Title: "Multilingual Dialect AI Engine",
    t4Desc: "Tuned for Egyptian Arabic, Gulf dialects, French, and English—with instant human escalation whenever your team wants to step in.",
  },
  ar: {
    badge: "آراء الشركات الحقيقية والشفافية التامة",
    title1: "بُني لتجارة اجتماعية حديثة.",
    title2: "بشفافية ومصداقية تامة.",
    subtitle: "نؤمن بأن الثقة تُكتسب من خلال الشفافية وتقييمات التجار الحقيقيين—وليس من خلال الاقتباسات الوهمية أو الإحصائيات المبالغ فيها.",
    emptyTitle: "تقييمات حقيقية — للشركات الموثقة فقط",
    emptyDesc: "نرفض نشر أي تقييمات وهمية أو نجوم غير حقيقية. تظهر هنا تقييمات التجار الحقيقيين بعد التحقق من حساباتهم. هل تستخدم سيلورا لمتجرك بالفعل؟ شاركنا تجربتك الحقيقية.",
    writeReviewBtn: "أضف تقييم متجرك",
    joinBtn: "ابدأ التجربة المجانية 14 يوم",
    reviewsTitle: "ماذا يقول التجار الموثقون",
    verifiedLabel: "تاجر موثق",
    storyBadge: "قصة المؤسس والبناء",
    storyTitle: "لماذا قمنا ببناء Sellora",
    storyP1: "كمهندسي برمجيات في مصر والشرق الأوسط، شاهدنا أصحاب المتاجر يعانون يومياً من التشتت بين عشرات محادثات واتساب وإنستجرام، ونسخ الأسعار يدوياً حتى منتصف الليل، وفقدان الطلبات بين الإيصالات والمحادثات المتفرقة.",
    storyP2: "أدركنا أن الروبوتات التقليدية لا تحل المشكلة. لذلك بنينا Sellora ليكون نظام التشغيل الموحد للتجارة الاجتماعية—يربط 5 قنوات تواصل، والكتالوج ومخزون شوبيفاي، ومراجعة إيصالات الدفع بالذكاء الاصطناعي مع موافقة التاجر بنقرة واحدة، وتتبع الشحن في مساحة عمل واحدة.",
    techBadge: "الشفافية التقنية وأمان البيانات",
    techTitle: "بنية تحتية مصممة لمتاجر حقيقية",
    t1Title: "بنية سحابية حديثة وسريعة",
    t1Desc: "مبنية باستخدام Next.js و Supabase لأداء سريع ومزامنة لحظية للمحادثات والطلبات.",
    t2Title: "عزل Supabase RLS وتحقق ثنائي اختياري",
    t2Desc: "سياسات عزل بيانات صارمة لكل متجر مع خيار تفعيل التحقق الثنائي (TOTP 2FA) لكل جلسة.",
    t3Title: "ربط APIs وويب هوك موثق",
    t3Desc: "تحقق تشفيري (HMAC) لرسائل Meta (واتساب وإنستجرام وماسنجر) وتليجرام وشوبيفاي و Stripe.",
    t4Title: "محرك ذكاء اصطناعي متعدد اللهجات",
    t4Desc: "يفهم العامية المصرية واللهجات الخليجية والعربية والإنجليزية والفرنسية مع تحويل فوري للفريق البشري عند الحاجة.",
  },
  fr: {
    badge: "Avis d'Entreprises Vérifiés & Transparence",
    title1: "Conçu pour le Commerce Social.",
    title2: "100% Transparent, Zéro BS.",
    subtitle: "Nous croyons que la confiance se mérite par la transparence et de vrais retours marchands — jamais par de faux témoignages.",
    emptyTitle: "Avis Marchands Réels — Entreprises Vérifiées Uniquement",
    emptyDesc: "Nous refusons de publier de fausses citations ou de fausses étoiles. Les avis approuvés des boutiques utilisant Sellora apparaissent ici. Vous utilisez déjà Sellora ? Partagez votre retour honnête.",
    writeReviewBtn: "Laisser un Avis Marchand",
    joinBtn: "Essai Gratuit 14 Jours",
    reviewsTitle: "Ce que disent nos Marchands Vérifiés",
    verifiedLabel: "Marchand Vérifié",
    storyBadge: "L'HISTOIRE DU FONDATEUR",
    storyTitle: "Pourquoi nous avons créé Sellora",
    storyP1: "En tant qu'ingénieurs logiciels dans la région MENA, nous avons vu les commerçants jongler chaque nuit entre des dizaines de fils WhatsApp et Instagram, copier-coller les prix et perdre des commandes dans des conversations dispersées.",
    storyP2: "Nous avons conçu Sellora comme le système d'exploitation unifié du commerce social — reliant 5 canaux de messagerie, le catalogue & Shopify, la vérification OCR des preuves de paiement avec validation marchand en 1 clic, et le suivi AfterShip.",
    techBadge: "TRANSPARENCE TECHNIQUE & SÉCURITÉ",
    techTitle: "Une Infrastructure Conçue pour la Production",
    t1Title: "Architecture Serverless Moderne",
    t1Desc: "Construit avec Next.js et Supabase pour un chargement rapide et une synchronisation temps réel.",
    t2Title: "Supabase RLS & 2FA Optionnelle",
    t2Desc: "Isolation stricte des données par espace de travail (RLS) et authentification 2FA TOTP par session disponible en option.",
    t3Title: "APIs Cloud & Webhooks Signés",
    t3Desc: "Vérification cryptographique HMAC pour Meta (WhatsApp, Instagram, Messenger), Telegram, Shopify et Stripe.",
    t4Title: "Moteur IA Multilingue & Dialectes",
    t4Desc: "Optimisé pour l'arabe égyptien, les dialectes du Golfe, le français et l'anglais avec escalade humaine instantanée.",
  },
};

export default function HonestTrustSection() {
  const { lang, dir } = useLanguage();
  const d = TRUST_DICT[lang] || TRUST_DICT.en;
  const [reviews, setReviews] = useState([]);
  const [avgRating, setAvgRating] = useState(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    fetch("/api/platform-reviews")
      .then((r) => (r.ok ? r.json() : { reviews: [] }))
      .then((data) => {
        setReviews(Array.isArray(data.reviews) ? data.reviews : []);
        setAvgRating(data.averageRating ?? null);
      })
      .catch(() => {})
      .finally(() => setLoaded(true));
  }, []);

  return (
    <section className="section" id="testimonials" style={{ background: "var(--bg-primary)", padding: "80px 0", direction: dir }}>
      <div className="landing-container">
        {/* Header */}
        <div style={{ textAlign: "center", marginBottom: "48px" }}>
          <span className="designer-badge" style={{ marginBottom: "16px" }}>
            <Image src="/logo.png" alt="Sellora" width={18} height={18} style={{ borderRadius: 4 }} /> {d.badge}
          </span>
          <h2 className="designer-title" style={{ fontSize: "2.8rem" }}>
            {d.title1} <span style={{ color: "#34d399" }}>{d.title2}</span>
          </h2>
          <p className="designer-subtitle" style={{ maxWidth: "680px" }}>
            {d.subtitle}
          </p>
        </div>

        {/* ================= 1. REAL VERIFIED BUSINESS REVIEWS ================= */}
        <div style={{ background: "linear-gradient(180deg, rgba(255, 255, 255, 0.03) 0%, rgba(255, 255, 255, 0.01) 100%)", border: "1px solid rgba(255, 255, 255, 0.1)", borderRadius: "20px", padding: "40px", marginBottom: "64px", textAlign: "center", position: "relative", overflow: "hidden" }}>
          {loaded && reviews.length > 0 ? (
            <>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "16px", marginBottom: "28px", textAlign: dir === "rtl" ? "right" : "left" }}>
                <div>
                  <h3 style={{ fontSize: "24px", fontWeight: 800, color: "#fff", margin: "0 0 6px" }}>
                    {d.reviewsTitle}
                  </h3>
                  {avgRating !== null && (
                    <div style={{ display: "inline-flex", alignItems: "center", gap: "8px", fontSize: "14px", color: "#cbd5e1" }}>
                      <span style={{ display: "inline-flex", gap: "2px", color: "#fbbf24" }}>
                        {[1, 2, 3, 4, 5].map((s) => (
                          <Star key={s} size={15} fill={s <= Math.round(avgRating) ? "#fbbf24" : "transparent"} color="#fbbf24" />
                        ))}
                      </span>
                      <strong>{avgRating} / 5.0</strong>
                      <span style={{ color: "#94a3b8" }}>({reviews.length} {reviews.length === 1 ? "verified business" : "verified businesses"})</span>
                    </div>
                  )}
                </div>
                <Link href="/review" className="btn-designer-secondary" style={{ textDecoration: "none", display: "inline-flex", alignItems: "center", gap: "8px", padding: "10px 18px", fontSize: "13px" }}>
                  <PenSquare size={15} /> {d.writeReviewBtn}
                </Link>
              </div>

              <div className="trust-skeleton-grid" style={{ marginBottom: 0 }}>
                {reviews.map((rev) => (
                  <div
                    key={rev.id}
                    style={{
                      background: "rgba(255, 255, 255, 0.03)",
                      border: "1px solid rgba(255, 255, 255, 0.08)",
                      borderRadius: "14px",
                      padding: "22px",
                      textAlign: dir === "rtl" ? "right" : "left",
                      display: "flex",
                      flexDirection: "column",
                      justifyContent: "space-between",
                      gap: "14px",
                    }}
                  >
                    <div>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "10px" }}>
                        <div style={{ display: "flex", gap: "3px" }}>
                          {[1, 2, 3, 4, 5].map((s) => (
                            <Star key={s} size={14} fill={s <= rev.rating ? "#fbbf24" : "transparent"} color={s <= rev.rating ? "#fbbf24" : "#475569"} />
                          ))}
                        </div>
                        <span style={{ fontSize: "10.5px", color: "#34d399", fontWeight: 700, display: "inline-flex", alignItems: "center", gap: "4px" }}>
                          <CheckCircle2 size={12} /> {d.verifiedLabel}
                        </span>
                      </div>
                      <p style={{ fontSize: "13.5px", color: "#e2e8f0", lineHeight: 1.65, margin: 0 }}>
                        &ldquo;{rev.review_text}&rdquo;
                      </p>
                    </div>
                    <div style={{ borderTop: "1px solid rgba(255,255,255,0.06)", paddingTop: "12px" }}>
                      <div style={{ fontSize: "13px", fontWeight: 700, color: "#fff" }}>{rev.author_name}</div>
                      <div style={{ fontSize: "11.5px", color: "#94a3b8" }}>
                        {rev.author_role ? `${rev.author_role} • ` : ""}{rev.store_name}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <>
              <div style={{ width: "56px", height: "56px", borderRadius: "16px", background: "rgba(99, 102, 241, 0.15)", color: "#818cf8", display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 16px", border: "1px solid rgba(99, 102, 241, 0.3)" }}>
                <MessageSquareQuote size={28} />
              </div>
              <h3 style={{ fontSize: "22px", fontWeight: 800, color: "#fff", marginBottom: "12px" }}>
                {d.emptyTitle}
              </h3>
              <p style={{ fontSize: "14.5px", color: "#94a3b8", maxWidth: "640px", margin: "0 auto 28px", lineHeight: 1.65 }}>
                {d.emptyDesc}
              </p>

              <div style={{ display: "flex", justifyContent: "center", gap: "14px", flexWrap: "wrap" }}>
                <Link href="/review" className="btn-designer-primary" style={{ textDecoration: "none", display: "inline-flex", alignItems: "center", gap: "8px" }}>
                  <PenSquare size={16} /> {d.writeReviewBtn}
                </Link>
                <Link href="/signup" className="btn-designer-secondary" style={{ textDecoration: "none", display: "inline-flex", alignItems: "center", gap: "8px" }}>
                  {d.joinBtn} <ArrowRight size={16} style={{ transform: dir === "rtl" ? "rotate(180deg)" : "none" }} />
                </Link>
              </div>
            </>
          )}
        </div>

        {/* ================= 2. FOUNDER & BUILDER STORY SECTION ================= */}
        <div className="trust-story-grid">
          <div style={{ textAlign: dir === "rtl" ? "right" : "left" }}>
            <div style={{ fontSize: "11px", fontWeight: 800, color: "#818cf8", textTransform: "uppercase", letterSpacing: "0.08em", display: "flex", alignItems: "center", gap: "6px", marginBottom: "12px", flexDirection: dir === "rtl" ? "row-reverse" : "row" }}>
              <HeartHandshake size={14} /> {d.storyBadge}
            </div>
            <h3 style={{ fontSize: "28px", fontWeight: 800, color: "#fff", marginBottom: "16px" }}>
              {d.storyTitle}
            </h3>
            <p style={{ fontSize: "14.5px", color: "#e2e8f0", lineHeight: 1.7, marginBottom: "16px" }}>
              {d.storyP1}
            </p>
            <p style={{ fontSize: "14.5px", color: "#cbd5e1", lineHeight: 1.7 }}>
              {d.storyP2}
            </p>
          </div>

          <div style={{ background: "rgba(0, 0, 0, 0.4)", border: "1px solid rgba(255, 255, 255, 0.08)", borderRadius: "18px", padding: "28px", display: "flex", flexDirection: "column", gap: "16px" }}>
            <div style={{ fontSize: "13px", fontWeight: 700, color: "#fff", display: "flex", alignItems: "center", gap: "8px", flexDirection: dir === "rtl" ? "row-reverse" : "row" }}>
              <Terminal size={16} color="#34d399" /> <span>Our Core Builder Principles</span>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: "12px", fontSize: "13px", color: "#94a3b8" }}>
              <div style={{ display: "flex", alignItems: "flex-start", gap: "8px", flexDirection: dir === "rtl" ? "row-reverse" : "row" }}>
                <CheckCircle2 size={16} color="#10b981" style={{ flexShrink: 0, marginTop: "2px" }} />
                <span><strong>No Fake Reviews:</strong> Every business review published here comes from a verified Sellora account.</span>
              </div>
              <div style={{ display: "flex", alignItems: "flex-start", gap: "8px", flexDirection: dir === "rtl" ? "row-reverse" : "row" }}>
                <CheckCircle2 size={16} color="#10b981" style={{ flexShrink: 0, marginTop: "2px" }} />
                <span><strong>Arabic &amp; Dialect Native:</strong> Engineered from day one for Egypt and the Gulf, alongside English and French.</span>
              </div>
              <div style={{ display: "flex", alignItems: "flex-start", gap: "8px", flexDirection: dir === "rtl" ? "row-reverse" : "row" }}>
                <CheckCircle2 size={16} color="#10b981" style={{ flexShrink: 0, marginTop: "2px" }} />
                <span><strong>AI Speed + Merchant Control:</strong> AI handles routine DMs and payment screenshot OCR while you stay in charge of approvals and escalations.</span>
              </div>
            </div>
          </div>
        </div>

        {/* ================= 3. TECHNICAL TRANSPARENCY & SECURITY ================= */}
        <div>
          <div style={{ textAlign: "center", marginBottom: "32px" }}>
            <span style={{ fontSize: "11px", fontWeight: 800, color: "#34d399", textTransform: "uppercase", letterSpacing: "0.08em", display: "inline-flex", alignItems: "center", gap: "6px" }}>
              <Lock size={14} /> {d.techBadge}
            </span>
            <h3 style={{ fontSize: "26px", fontWeight: 800, color: "#fff", marginTop: "6px" }}>
              {d.techTitle}
            </h3>
          </div>

          <div className="trust-tech-grid">
            {[
              { icon: <Code2 size={22} color="#818cf8" />, title: d.t1Title, desc: d.t1Desc, border: "#6366f1" },
              { icon: <Server size={22} color="#34d399" />, title: d.t2Title, desc: d.t2Desc, border: "#10b981" },
              { icon: <ShieldCheck size={22} color="#f59e0b" />, title: d.t3Title, desc: d.t3Desc, border: "#f59e0b" },
              { icon: <Sparkles size={22} color="#00d2ff" />, title: d.t4Title, desc: d.t4Desc, border: "#00d2ff" },
            ].map((item, i) => (
              <div
                key={i}
                className="designer-card"
                style={{
                  padding: "24px",
                  display: "flex",
                  flexDirection: "column",
                  gap: "12px",
                  borderTop: `3px solid ${item.border}`,
                  textAlign: dir === "rtl" ? "right" : "left",
                }}
              >
                <div style={{ width: "44px", height: "44px", borderRadius: "12px", background: "rgba(255, 255, 255, 0.04)", display: "flex", alignItems: "center", justifyContent: "center", border: "1px solid rgba(255, 255, 255, 0.08)" }}>
                  {item.icon}
                </div>
                <h4 style={{ fontSize: "16px", fontWeight: 700, color: "#fff" }}>{item.title}</h4>
                <p style={{ fontSize: "12.5px", color: "#94a3b8", lineHeight: 1.6 }}>{item.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
