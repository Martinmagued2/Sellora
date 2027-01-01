"use client";

import React, { useState } from "react";
import { Send, Bot, Check, Sparkles, MessageSquare, ShieldCheck, Zap, RefreshCw, ShoppingBag, Truck, CreditCard, ArrowRight } from "lucide-react";
import Image from "next/image";
import { useLanguage } from "@/lib/i18n/LanguageContext";
import "./landing.css";

const PRESETS_DICT = {
  en: [
    {
      id: "price",
      icon: <ShoppingBag size={16} color="#818cf8" />,
      label: "🛍️ Price & Size Availability Inquiry",
      userQuery: "How much is the linen skirt, what sizes are available, and is there shipping to Nasr City?",
      aiReply: "Welcome! 👗 The linen skirt is 850 EGP and sizes (M, L, XL) are currently in stock. Express shipping to Nasr City arrives within 24 hours for 50 EGP. Which size would you like to order?",
      actions: ["⚡ Order Size M (COD)", "💳 Pay via InstaPay / Wallet", "💬 Chat with Support"],
      backendLogs: [
        { text: "Detected English • Intent: Price & Availability", time: "0.1s" },
        { text: "Queried Store Catalog • SKU: SK-LINEN-01 (In Stock)", time: "0.3s" },
        { text: "Applied Store Shipping Policy for Cairo / Nasr City", time: "0.5s" },
        { text: "Generated Quick Replies for Customer", time: "0.6s" },
      ],
    },
    {
      id: "tracking",
      icon: <Truck size={16} color="#34d399" />,
      label: "📦 Order Status Lookup #1042",
      userQuery: "I ordered #1042 two days ago and need to check where my package is right now.",
      aiReply: "Hello Mohamed! 📦 Order #1042 is marked as Shipped with tracking number ARA-88412. Once AfterShip receives the next carrier scan, we'll share the latest update here automatically. Need to speak with our team?",
      actions: ["📍 View Order Details", "💬 Message Support Team", "🛍️ Browse More Items"],
      backendLogs: [
        { text: "Extracted Order ID #1042 • Verified Customer Match", time: "0.2s" },
        { text: "Queried Workspace Orders & AfterShip Tracking Record", time: "0.4s" },
        { text: "Retrieved Order Status & Tracking Number", time: "0.6s" },
        { text: "Logged Conversation Update in Unified Inbox", time: "0.7s" },
      ],
    },
    {
      id: "payment",
      icon: <CreditCard size={16} color="#f59e0b" />,
      label: "💳 InstaPay & Vodafone Cash Proof Review",
      userQuery: "I want to pay with InstaPay or Vodafone Cash. How do I confirm my transfer?",
      aiReply: "Easy! You can transfer to our InstaPay handle (store@instapay) or Vodafone Cash wallet, then drop your transfer screenshot right here in chat. Sellora reads the transfer details with AI OCR and queues it for 1-click confirmation from our team!",
      actions: ["📲 Copy InstaPay Handle", "📸 Upload Transfer Screenshot", "💵 Choose Cash on Delivery"],
      backendLogs: [
        { text: "Detected Payment Query • Methods: InstaPay / Vodafone Cash / COD", time: "0.1s" },
        { text: "Loaded Merchant Payment Handles from Workspace Settings", time: "0.3s" },
        { text: "AI OCR Proof Handler Ready for Transfer Screenshot", time: "0.5s" },
        { text: "Order Marked Awaiting Payment Proof Verification", time: "0.6s" },
      ],
    },
  ],
  ar: [
    {
      id: "price",
      icon: <ShoppingBag size={16} color="#818cf8" />,
      label: "🛍️ الاستفسار عن السعر والمقاسات (اللهجة المصرية)",
      userQuery: "كام سعر الجيبة الكتان والمقاسات المتاحة؟ وهل في شحن لمدينة نصر؟",
      aiReply: "أهلاً بك يا فندم! 👗 الجيبة الكتان سعرها 850 ج.م والمقاسات المتاحة حالياً (M, L, XL). الشحن لمدينة نصر بيوصل خلال 24 ساعة ومصاريف الشحن 50 ج.م. تحبي نجهزلك مقاس إيه؟",
      actions: ["⚡ طلب مقاس M (عند الاستلام)", "💳 الدفع بـ InstaPay / فودافون كاش", "💬 التحدث مع خدمة العملاء"],
      backendLogs: [
        { text: "Detected Egyptian Arabic dialect • Intent: Price & Availability", time: "0.1s" },
        { text: "Queried Store Catalog • SKU: SK-LINEN-01 (In Stock)", time: "0.3s" },
        { text: "Applied Store Shipping Policy for Cairo / Nasr City", time: "0.5s" },
        { text: "Generated Quick Replies for Customer", time: "0.6s" },
      ],
    },
    {
      id: "tracking",
      icon: <Truck size={16} color="#34d399" />,
      label: "📦 متابعة حالة الأوردر #1042",
      userQuery: "أنا طلبت أوردر #1042 من يومين ومحتاج أعرف وصل لغاية فين؟",
      aiReply: "أهلاً يا أستاذ محمد! 📦 أوردر #1042 حالته حالياً تم الشحن برقم تتبع ARA-88412. أول ما شركة الشحن تحدث الحالة على AfterShip هيتبعتلك التحديث فوراً هنا. هل محتاج تتواصل مع فريقنا؟",
      actions: ["📍 عرض تفاصيل الأوردر", "💬 التحدث مع خدمة العملاء", "🛍️ تصفح منتجات أخرى"],
      backendLogs: [
        { text: "Extracted Order ID #1042 • Verified Customer Match", time: "0.2s" },
        { text: "Queried Workspace Orders & AfterShip Tracking Record", time: "0.4s" },
        { text: "Retrieved Order Status & Tracking Number", time: "0.6s" },
        { text: "Logged Conversation Update in Unified Inbox", time: "0.7s" },
      ],
    },
    {
      id: "payment",
      icon: <CreditCard size={16} color="#f59e0b" />,
      label: "💳 مراجعة إيصالات InstaPay وفودافون كاش",
      userQuery: "عايز أدفع بإنستاباي أو فودافون كاش، إيه الطريقة عشان أأكد التحويل؟",
      aiReply: "بكل سهولة! تقدر تحول على حساب InstaPay (store@instapay) أو محفظة فودافون كاش وتبعتلنا صورة الإيصال هنا في الشات. نظام Sellora بيقرأ بيانات التحويل بالذكاء الاصطناعي ويجهزها لفريقنا لتأكيد الأوردر فوراً!",
      actions: ["📲 نسخ حساب InstaPay", "📸 إرسال صورة الإيصال", "💵 الدفع عند الاستلام"],
      backendLogs: [
        { text: "Detected Payment Query • Methods: InstaPay / Vodafone Cash / COD", time: "0.1s" },
        { text: "Loaded Merchant Payment Handles from Workspace Settings", time: "0.3s" },
        { text: "AI OCR Proof Handler Ready for Transfer Screenshot", time: "0.5s" },
        { text: "Order Marked Awaiting Payment Proof Verification", time: "0.6s" },
      ],
    },
  ],
  fr: [
    {
      id: "price",
      icon: <ShoppingBag size={16} color="#818cf8" />,
      label: "🛍️ Demande de Prix & Disponibilité des Tailles",
      userQuery: "Quel est le prix de la jupe en lin, les tailles disponibles, et y a-t-il une livraison au Caire ?",
      aiReply: "Bienvenue ! 👗 La jupe en lin coûte 850 EGP et les tailles (M, L, XL) sont en stock. Livraison au Caire sous 24h pour 50 EGP. Quelle taille souhaitez-vous commander ?",
      actions: ["⚡ Commander Taille M (COD)", "💳 Payer via InstaPay / Wallet", "💬 Parler au Support"],
      backendLogs: [
        { text: "Langue détectée: Français • Intention: Prix & Stock", time: "0.1s" },
        { text: "Interrogation Catalogue • SKU: SK-LINEN-01 (En Stock)", time: "0.3s" },
        { text: "Politique de livraison Le Caire appliquée", time: "0.5s" },
        { text: "Génération des réponses rapides client", time: "0.6s" },
      ],
    },
    {
      id: "tracking",
      icon: <Truck size={16} color="#34d399" />,
      label: "📦 Suivi de Commande #1042",
      userQuery: "J'ai commandé #1042 il y a deux jours et je souhaite savoir où en est mon colis.",
      aiReply: "Bonjour Mohamed ! 📦 La commande #1042 est expédiée avec le numéro de suivi ARA-88412. Dès la prochaine mise à jour AfterShip, vous recevrez une notification ici. Souhaitez-vous parler à notre équipe ?",
      actions: ["📍 Détails de la Commande", "💬 Contacter le Support", "🛍️ Voir d'autres Articles"],
      backendLogs: [
        { text: "ID Commande #1042 extrait • Client Vérifié", time: "0.2s" },
        { text: "Consultation Commandes & Suivi AfterShip", time: "0.4s" },
        { text: "Statut & Numéro de Suivi Récupérés", time: "0.6s" },
        { text: "Mise à jour enregistrée dans la boîte unifiée", time: "0.7s" },
      ],
    },
    {
      id: "payment",
      icon: <CreditCard size={16} color="#f59e0b" />,
      label: "💳 Vérification InstaPay & Vodafone Cash",
      userQuery: "Je souhaite payer par InstaPay ou Vodafone Cash. Comment confirmer mon transfert ?",
      aiReply: "Très simple ! Effectuez le transfert vers notre compte InstaPay (store@instapay) ou Vodafone Cash puis envoyez la capture ici. Sellora extrait les détails par OCR IA et prépare la validation en 1 clic pour notre équipe !",
      actions: ["📲 Copier Compte InstaPay", "📸 Envoyer Capture de Transfert", "💵 Paiement à la Livraison"],
      backendLogs: [
        { text: "Requête Paiement • Méthodes: InstaPay / Vodafone Cash / COD", time: "0.1s" },
        { text: "Coordonnées Marchand Chargées", time: "0.3s" },
        { text: "Analyse OCR IA Prête pour le Reçu", time: "0.5s" },
        { text: "Commande en attente de validation marchand", time: "0.6s" },
      ],
    },
  ],
};

const UI_DICT = {
  en: {
    badge: "Interactive Live Simulator",
    title1: "Test Sellora's AI Right Here.",
    title2: "No Sign Up Required.",
    subtitle: "Select a common e-commerce scenario below to watch how Sellora's AI handles dialect, inventory, and instant checkouts.",
    step1: "1. Select a Customer Query Scenario:",
    or: "OR TYPE YOUR OWN",
    placeholder: "Type your inquiry here (e.g., Do you offer bulk discounts?)...",
    logHeader: "BACKEND AUTOMATION EXECUTION LOG",
    logSpeed: "● Live 0.7s Avg",
    waHeader: "Unified Social Inbox (IG, Messenger & WhatsApp)",
    waOnline: "Online • Auto-Reply in 0.6s",
    simDevice: "Simulated Customer Device",
    aiTyping: "Sellora AI is crafting response & checking Shopify...",
    aiBadge: "⚡ SELLORA AI AUTO-PILOT",
    footerVerified: "🔒 Verified Meta Business Solution • End-to-End Automated E-Commerce Workflow",
    customReply: "Hello! 🚀 Received your inquiry: ",
    customReplyEnd: ". Sellora's AI engine is analyzing your request, checking Shopify live stock, and generating an instant dialect response!",
  },
  ar: {
    badge: "المحاكي التفاعلي المباشر",
    title1: "جرب ذكاء Sellora الآن بنفسك.",
    title2: "بدون تسجيل حساب.",
    subtitle: "اختر أحد سيناريوهات التجارة الإلكترونية الشائعة أدناه لتشاهد كيف يتعامل ذكاء Sellora مع اللهجة، والمخزون، والدفع الفوري.",
    step1: "1. اختر سيناريو استفسار العميل:",
    or: "أو اكتب سؤالك الخاص",
    placeholder: "اكتب استفسارك هنا (مثال: هل في خصم على الكميات؟)...",
    logHeader: "سجل تنفيذ الأتمتة في الخلفية",
    logSpeed: "● استجابة 0.7 ثانية",
    waHeader: "صندوق المحادثات الموحد (إنستجرام وفيسبوك وواتساب)",
    waOnline: "متصل • رد تلقائي في 0.6 ثانية",
    simDevice: "محاكاة هاتف العميل",
    aiTyping: "نظام Sellora يحلل السؤال ويراجع شوبيفاي...",
    aiBadge: "⚡ طيار SELLORA الآلي",
    footerVerified: "🔒 شريك معتمد من Meta • أتمتة شاملة للتجارة الإلكترونية",
    customReply: "أهلاً بك! 🚀 استلمنا استفسارك: ",
    customReplyEnd: ". يقوم ذكاء Sellora حالياً بتحليل سؤالك، ومراجعة مخزون شوبيفاي، وإصدار رد فوري باللهجة المصرية الدقيقة!",
  },
  fr: {
    badge: "Simulateur Interactif en Direct",
    title1: "Testez l'IA Sellora Ici.",
    title2: "Sans Inscription.",
    subtitle: "Sélectionnez un scénario e-commerce ci-dessous pour voir comment l'IA Sellora gère le dialecte, le stock et les paiements.",
    step1: "1. Sélectionnez un Scénario Client :",
    or: "OU TAPEZ VOTRE QUESTION",
    placeholder: "Posez votre question ici (ex: Proposez-vous des remises en gros ?)...",
    logHeader: "JOURNAL D'EXÉCUTION AUTOMATISÉE",
    logSpeed: "● Moy. 0,7s en direct",
    waHeader: "Boîte Sociale Unifiée (IG, Messenger & WhatsApp)",
    waOnline: "En ligne • Réponse auto en 0,6s",
    simDevice: "Appareil Client Simulé",
    aiTyping: "L'IA Sellora rédige la réponse & vérifie Shopify...",
    aiBadge: "⚡ PILOTE AUTO IA SELLORA",
    footerVerified: "🔒 Solution Vérifiée Meta • Flux E-Commerce 100% Automatisé",
    customReply: "Bonjour ! 🚀 Reçu : ",
    customReplyEnd: ". L'IA Sellora analyse votre demande, vérifie le stock Shopify et formule une réponse personnalisée instantanée !",
  },
};

export default function InteractiveSandbox() {
  const { lang, dir } = useLanguage();
  const presets = PRESETS_DICT[lang] || PRESETS_DICT.en;
  const u = UI_DICT[lang] || UI_DICT.en;

  const [selectedPreset, setSelectedPreset] = useState(presets[0]);
  const [customInput, setCustomInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [activeLog, setActiveLog] = useState(3);
  const [actionFeedback, setActionFeedback] = useState(null);

  // When language switches, switch to preset 0 of new lang if user hadn't typed custom
  React.useEffect(() => {
    if (selectedPreset.id !== "custom") {
      setSelectedPreset(presets[0]);
    }
  }, [lang, presets]);

  const handleSelectPreset = (preset) => {
    setSelectedPreset(preset);
    setCustomInput("");
    triggerAIAnimation();
  };

  const handleCustomSubmit = (e) => {
    e.preventDefault();
    if (!customInput.trim()) return;

    const customObj = {
      id: "custom",
      icon: <Sparkles size={16} color="#818cf8" />,
      label: "💬 Custom Customer Inquiry",
      userQuery: customInput,
      aiReply: `${u.customReply}"${customInput}"${u.customReplyEnd}`,
      actions: ["⚡ Confirm Order", "💬 Connect Human Agent", "🌟 View Store Catalog"],
      backendLogs: [
        { text: "Processing Custom Dialect NLP Query", time: "0.2s" },
        { text: "Searching Shopify Knowledge Base & FAQ Engine", time: "0.4s" },
        { text: "Formulating Personalized Response with Store Personality", time: "0.6s" },
        { text: "Response Generated • Ready to Send", time: "0.8s" },
      ],
    };
    setSelectedPreset(customObj);
    triggerAIAnimation();
  };

  const triggerAIAnimation = () => {
    setLoading(true);
    setActiveLog(0);
    const t1 = setTimeout(() => setActiveLog(1), 300);
    const t2 = setTimeout(() => setActiveLog(2), 600);
    const t3 = setTimeout(() => {
      setActiveLog(3);
      setLoading(false);
    }, 900);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
      clearTimeout(t3);
    };
  };

  return (
    <div className="designer-card" style={{ maxWidth: "1050px", margin: "0 auto", padding: "36px", direction: dir }}>
      <div style={{ textAlign: "center", marginBottom: "32px" }}>
        <span className="designer-badge" style={{ marginBottom: "12px" }}>
          <span className="dot" /> {u.badge}
        </span>
        <h3 style={{ fontSize: "28px", fontWeight: 800, color: "#fff", marginBottom: "8px" }}>
          {u.title1} <span style={{ color: "#818cf8" }}>{u.title2}</span>
        </h3>
        <p style={{ fontSize: "14px", color: "#94a3b8", maxWidth: "600px", margin: "0 auto" }}>
          {u.subtitle}
        </p>
      </div>

      <div className="sandbox-grid">
        {/* ================= LEFT COLUMN: SCENARIOS & INPUT ================= */}
        <div style={{ display: "flex", flexDirection: "column", gap: "12px", textAlign: dir === "rtl" ? "right" : "left" }}>
          <label style={{ fontSize: "12px", fontWeight: 700, color: "#cbd5e1", textTransform: "uppercase", letterSpacing: "0.05em" }}>
            {u.step1}
          </label>

          <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
            {presets.map((p) => (
              <button
                key={p.id}
                onClick={() => handleSelectPreset(p)}
                className={`preset-button ${selectedPreset.id === p.id ? "active" : ""}`}
                style={{ flexDirection: dir === "rtl" ? "row-reverse" : "row" }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "10px", flexDirection: dir === "rtl" ? "row-reverse" : "row" }}>
                  {p.icon}
                  <span>{p.label}</span>
                </div>
                <span style={{ fontSize: "12px", opacity: 0.6 }}>{dir === "rtl" ? "←" : "→"}</span>
              </button>
            ))}
          </div>

          {/* Custom Customer Inquiry Form */}
          <form onSubmit={handleCustomSubmit} style={{ marginTop: "8px", display: "flex", flexDirection: "column", gap: "8px" }}>
            <span style={{ fontSize: "11px", fontWeight: 700, color: "#94a3b8", textTransform: "uppercase", letterSpacing: "0.06em" }}>
              {u.or}
            </span>
            <div style={{ display: "flex", gap: "8px", flexDirection: dir === "rtl" ? "row-reverse" : "row" }}>
              <input
                type="text"
                value={customInput}
                onChange={(e) => setCustomInput(e.target.value)}
                placeholder={u.placeholder}
                style={{
                  flex: 1,
                  padding: "10px 14px",
                  borderRadius: "10px",
                  background: "rgba(255, 255, 255, 0.04)",
                  border: "1px solid rgba(255, 255, 255, 0.12)",
                  color: "var(--text-primary)",
                  fontSize: "13px",
                  outline: "none",
                }}
              />
              <button
                type="submit"
                disabled={!customInput.trim()}
                className="btn-designer-primary"
                style={{ padding: "10px 16px", borderRadius: "10px", fontSize: "13px", opacity: customInput.trim() ? 1 : 0.5 }}
                aria-label="Send custom message"
              >
                <Send size={15} />
              </button>
            </div>
          </form>

          {/* Backend Actions Real-Time Log */}
          <div style={{ marginTop: "16px", background: "rgba(0, 0, 0, 0.6)", border: "1px solid rgba(255, 255, 255, 0.08)", borderRadius: "12px", padding: "16px" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "12px", borderBottom: "1px solid rgba(255,255,255,0.06)", paddingBottom: "8px", flexDirection: dir === "rtl" ? "row-reverse" : "row" }}>
              <span style={{ fontSize: "11px", fontWeight: 700, color: "#818cf8", display: "flex", alignItems: "center", gap: "6px", flexDirection: dir === "rtl" ? "row-reverse" : "row" }}>
                <Zap size={13} /> {u.logHeader}
              </span>
              <span style={{ fontSize: "10px", color: "#10b981", fontWeight: 700 }}>{u.logSpeed}</span>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
              {selectedPreset.backendLogs.map((log, i) => (
                <div
                  key={i}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    fontSize: "11px",
                    color: i <= activeLog ? "#e2e8f0" : "#475569",
                    transition: "color 0.3s ease",
                    flexDirection: dir === "rtl" ? "row-reverse" : "row",
                  }}
                >
                  <span style={{ display: "flex", alignItems: "center", gap: "6px", flexDirection: dir === "rtl" ? "row-reverse" : "row" }}>
                    {i <= activeLog ? <Check size={13} color="#10b981" /> : <span style={{ width: "13px", display: "inline-block" }}>○</span>}
                    {log.text}
                  </span>
                  <span style={{ fontFamily: "monospace", fontSize: "10px", color: i <= activeLog ? "#818cf8" : "#475569" }}>{log.time}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* ================= RIGHT COLUMN: WHATSAPP SIMULATOR ================= */}
        <div style={{ background: "#0c0c0e", border: "1px solid rgba(255, 255, 255, 0.12)", borderRadius: "16px", padding: "20px", display: "flex", flexDirection: "column", boxShadow: "0 20px 50px rgba(0,0,0,0.5)" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", borderBottom: "1px solid rgba(255,255,255,0.08)", paddingBottom: "14px", marginBottom: "16px", flexDirection: dir === "rtl" ? "row-reverse" : "row" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "10px", flexDirection: dir === "rtl" ? "row-reverse" : "row" }}>
              <Image src="/logo.png" alt="Sellora" width={32} height={32} style={{ borderRadius: 8 }} />
              <div>
                <div style={{ fontSize: "13px", fontWeight: 700, color: "#fff" }}>{u.waHeader}</div>
                <div style={{ fontSize: "11px", color: "#34d399", display: "flex", alignItems: "center", gap: "4px", flexDirection: dir === "rtl" ? "row-reverse" : "row" }}>
                  <span style={{ width: "6px", height: "6px", borderRadius: "50%", background: "#34d399" }} /> {u.waOnline}
                </div>
              </div>
            </div>
            <span style={{ fontSize: "11px", color: "#94a3b8", background: "rgba(255,255,255,0.05)", padding: "4px 10px", borderRadius: "8px" }}>
              {u.simDevice}
            </span>
          </div>

          {/* Chat simulator window */}
          <div style={{ flex: 1, background: "rgba(255,255,255,0.02)", border: "1px solid rgba(255,255,255,0.05)", borderRadius: "12px", padding: "16px", display: "flex", flexDirection: "column", gap: "14px", minHeight: "280px" }}>
            {actionFeedback && (
              <div style={{ background: "linear-gradient(135deg, #10b981, #059669)", color: "#fff", padding: "8px 12px", borderRadius: "8px", fontSize: "11px", fontWeight: 700, display: "flex", alignItems: "center", gap: "6px", boxShadow: "0 4px 12px rgba(16,185,129,0.3)", animation: "slide-down 0.2s ease" }}>
                <Check size={14} /> <span>{actionFeedback}</span>
              </div>
            )}
            {/* User message */}
            <div style={{ alignSelf: dir === "rtl" ? "flex-start" : "flex-end", background: "#056162", color: "#fff", padding: "10px 14px", borderRadius: "12px", borderTopRightRadius: dir === "rtl" ? "2px" : "12px", borderTopLeftRadius: dir === "rtl" ? "12px" : "2px", maxWidth: "85%", fontSize: "13px", lineHeight: 1.5, direction: dir }}>
              {selectedPreset.userQuery}
              <div style={{ fontSize: "10px", color: "rgba(255,255,255,0.6)", textAlign: dir === "rtl" ? "left" : "right", marginTop: "4px" }}>10:14 AM ✔✔</div>
            </div>

            {/* AI Reply */}
            {loading ? (
              <div style={{ alignSelf: dir === "rtl" ? "flex-end" : "flex-start", background: "rgba(255,255,255,0.06)", padding: "12px 18px", borderRadius: "12px", display: "flex", alignItems: "center", gap: "8px", flexDirection: dir === "rtl" ? "row-reverse" : "row" }}>
                <RefreshCw size={14} className="animate-spin" color="#818cf8" />
                <span style={{ fontSize: "12px", color: "#cbd5e1" }}>{u.aiTyping}</span>
              </div>
            ) : (
              <div style={{ alignSelf: dir === "rtl" ? "flex-end" : "flex-start", background: "#1f2937", color: "#fff", padding: "14px", borderRadius: "12px", borderTopLeftRadius: dir === "rtl" ? "12px" : "2px", borderTopRightRadius: dir === "rtl" ? "2px" : "12px", maxWidth: "90%", border: "1px solid rgba(99, 102, 241, 0.3)", boxShadow: "0 10px 25px rgba(0,0,0,0.4)" }}>
                <div style={{ display: "flex", alignItems: "center", gap: "6px", marginBottom: "6px", flexDirection: dir === "rtl" ? "row-reverse" : "row" }}>
                  <span style={{ background: "rgba(99, 102, 241, 0.2)", color: "#818cf8", padding: "2px 8px", borderRadius: "4px", fontSize: "10px", fontWeight: 700 }}>
                    {u.aiBadge}
                  </span>
                </div>
                <p style={{ fontSize: "13px", lineHeight: 1.6, margin: 0, direction: dir, color: "#f8fafc" }}>
                  {selectedPreset.aiReply}
                </p>

                {/* Quick actions button group */}
                <div style={{ marginTop: "12px", paddingTop: "12px", borderTop: "1px solid rgba(255,255,255,0.1)", display: "flex", flexDirection: "column", gap: "6px" }}>
                  {selectedPreset.actions.map((act, i) => (
                    <button
                      key={i}
                      onClick={() => {
                        setActionFeedback(`✔ Executed: "${act}" • Verified via Direct Cloud Webhooks`);
                        setTimeout(() => setActionFeedback(null), 4000);
                      }}
                      style={{
                        background: i === 0 ? "linear-gradient(135deg, #10b981, #059669)" : "rgba(255,255,255,0.06)",
                        color: "#fff",
                        border: i === 0 ? "none" : "1px solid rgba(255,255,255,0.1)",
                        padding: "8px 12px",
                        borderRadius: "8px",
                        fontSize: "12px",
                        fontWeight: 700,
                        cursor: "pointer",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        transition: "all 0.2s ease",
                        flexDirection: dir === "rtl" ? "row-reverse" : "row",
                      }}
                    >
                      <span>{act}</span>
                      <ArrowRight size={14} style={{ transform: dir === "rtl" ? "rotate(180deg)" : "none" }} />
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div style={{ marginTop: "14px", fontSize: "11px", color: "#64748b", textAlign: "center" }}>
            {u.footerVerified}
          </div>
        </div>
      </div>
    </div>
  );
}
