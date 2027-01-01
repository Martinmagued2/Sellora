'use client';

import { useState, useEffect } from 'react';
import { 
  Radar, Activity, Zap, ShoppingCart, AlertTriangle, 
  CheckCircle2, ArrowRight, ShieldAlert, Sparkles, Filter, Loader2, RefreshCw
} from 'lucide-react';
import { createClient } from "@/lib/supabase/client";
import { useEffectiveAccount } from "@/lib/account-context";
import { useCurrentStore } from "@/lib/store-context";
import { useToast } from "../components/ToastProvider";

export default function IntentRadarPage() {
  const toast = useToast();
  const { effectiveAccountId } = useEffectiveAccount();
  const { currentStoreId } = useCurrentStore();
  const [sessions, setSessions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [activeNotification, setActiveNotification] = useState(null);

  const fetchLiveIntentSessions = async () => {
    try {
      const supabase = createClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;
      const acctId = effectiveAccountId || user.id;

      // 1. Fetch workspace currency & owned store IDs
      const [{ data: acct }, { data: ownedStores }] = await Promise.all([
        supabase.from('accounts').select('currency').eq('id', acctId).maybeSingle(),
        supabase.from('stores').select('id').eq('account_id', acctId),
      ]);
      const currency = acct?.currency || 'EGP';
      const ownedStoreIds = (ownedStores || []).map(s => s.id);
      const targetStoreIds = currentStoreId && ownedStoreIds.includes(currentStoreId)
        ? [currentStoreId]
        : ownedStoreIds;

      // 2. Fetch real Intent Sessions strictly scoped to this workspace's stores
      let dbSessions = [];
      if (targetStoreIds.length > 0) {
        const { data } = await supabase
          .from('intent_sessions')
          .select('*')
          .in('store_id', targetStoreIds)
          .order('updated_at', { ascending: false })
          .limit(20);
        dbSessions = data || [];
      }

      // 3. Fetch recent live open conversations for active visitor Intent scoring
      const { data: dbConversations } = await supabase
        .from('conversations')
        .select(`
          id, channel, status, updated_at,
          customer:customers ( id, name, phone )
        `)
        .eq('account_id', acctId)
        .order('updated_at', { ascending: false })
        .limit(10);

      let mergedSessions = [];

      if (dbSessions.length > 0) {
        mergedSessions = dbSessions.map(s => ({
          id: s.id,
          storeId: s.store_id,
          source: 'intent_session',
          name: s.customer_name || 'Visitor',
          page: s.current_page || '/cart',
          cartValue: s.cart_value != null ? `${Number(s.cart_value).toLocaleString()} ${currency}` : '—',
          score: s.intent_score || 75,
          status: s.status || 'browsing',
          time: new Date(s.updated_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          issue: s.micro_offer_sent ? `Offer recorded: ${s.micro_offer_sent}` : 'Active browsing intent'
        }));
      }

      if (dbConversations && dbConversations.length > 0) {
        const convSessions = dbConversations.map(c => ({
          id: c.id,
          source: 'conversation',
          name: c.customer?.name || 'Store Visitor',
          page: `Channel: ${c.channel || 'Live Chat'}`,
          cartValue: '—',
          score: c.status === 'open' ? 85 : 50,
          status: c.status === 'open' ? 'hesitating' : 'browsing',
          time: new Date(c.updated_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          issue: `Conversation status: ${c.status}`
        }));
        mergedSessions = [...mergedSessions, ...convSessions];
      }

      setSessions(mergedSessions);
    } catch (err) {
      console.error("Intent Radar fetch error:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchLiveIntentSessions();
    const interval = setInterval(fetchLiveIntentSessions, 15000);
    return () => clearInterval(interval);
  }, [effectiveAccountId, currentStoreId]);

  const triggerIntervention = async (session, type) => {
    try {
      const supabase = createClient();

      if (session.source === 'conversation') {
        // Send an actual message to the customer's conversation
        const offerMessage =
          type === 'Free Shipping Popup'
            ? "Hi! We noticed you're still deciding — we'd love to offer you free shipping on your order if you'd like to check out today. Reply here to claim it!"
            : "Hi! Still thinking about your order? Reply here and we can share a 10% discount code to help you complete your purchase today.";
        const res = await fetch('/api/messages/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ conversationId: session.id, content: offerMessage, type: 'text' }),
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData.error || 'Failed to send offer message');
        }
        setSessions(prev => prev.map(s => s.id === session.id ? { ...s, status: 'converted', issue: `Sent via chat: ${type}` } : s));
        setActiveNotification(`Offer message (${type}) sent to ${session.name}.`);
      } else {
        if (!session.storeId) {
          throw new Error('Session is not linked to a store');
        }
        const { error } = await supabase
          .from('intent_sessions')
          .update({ status: 'converted', micro_offer_sent: type, intent_score: 99 })
          .eq('id', session.id)
          .eq('store_id', session.storeId);
        if (error) throw error;
        setSessions(prev => prev.map(s => s.id === session.id ? { ...s, status: 'converted', score: 99, issue: `Offer recorded: ${type}` } : s));
        setActiveNotification(`Micro-offer (${type}) recorded on session ${session.id.slice(0, 8)}.`);
      }
      setTimeout(() => setActiveNotification(null), 4000);
    } catch (err) {
      toast?.error("Failed to send intervention: " + err.message);
    }
  };

  if (loading) {
    return (
      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", minHeight: "60vh" }}>
        <Loader2 size={32} className="spin" style={{ color: "var(--accent-primary)" }} />
      </div>
    );
  }

  const highIntentCount = sessions.filter(s => s.score > 80).length;
  const hesitatingCount = sessions.filter(s => s.status === 'hesitating').length;

  return (
    <div style={{ paddingBottom: "var(--space-2xl)" }}>
      {/* Page Header */}
      <div className="page-header">
        <div>
          <h1 style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <Radar size={28} style={{ color: "var(--accent-primary-light)" }} />
            Predictive Intent Radar
          </h1>
          <p style={{ color: "var(--text-tertiary)", fontSize: 13, marginTop: 4 }}>
            Real-Time Live Visitor Scoring &amp; One-Click Autonomous Conversion Interventions
          </p>
        </div>
        <div className="page-header-actions">
          <button className="btn btn-secondary btn-sm" onClick={fetchLiveIntentSessions} title="Refresh telemetry">
            <RefreshCw size={14} /> Refresh
          </button>
          <span className="badge badge-success" style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <span style={{ width: 8, height: 8, borderRadius: "50%", background: "var(--accent-green)" }}></span>
            {sessions.length} Live Sessions Tracked
          </span>
        </div>
      </div>

      {activeNotification && (
        <div style={{
          padding: "var(--space-md) var(--space-lg)",
          background: "rgba(108, 92, 231, 0.15)",
          border: "1px solid rgba(108, 92, 231, 0.3)",
          borderRadius: "var(--radius-md)",
          color: "var(--accent-primary-light)",
          marginBottom: "var(--space-lg)",
          display: "flex", alignItems: "center", gap: 8, fontSize: 14, fontWeight: 500
        }}>
          <Sparkles size={18} />
          {activeNotification}
        </div>
      )}

      {/* Analytics Cards */}
      <div className="stats-grid" style={{
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
        gap: "var(--space-md)",
        marginBottom: "var(--space-xl)"
      }}>
        <div className="dashboard-panel" style={{ padding: "var(--space-lg)" }}>
          <div style={{ display: "flex", justifyContent: "space-between", color: "var(--text-tertiary)", fontSize: 12 }}>
            <span>High Intent Buyers</span>
            <Zap size={16} style={{ color: "var(--accent-green)" }} />
          </div>
          <div style={{ fontSize: 24, fontWeight: 700, marginTop: 8, color: "var(--text-primary)" }}>{highIntentCount} Visitors</div>
          <div style={{ fontSize: 12, color: "var(--accent-green)", marginTop: 4 }}>90%+ Conversion Probability</div>
        </div>

        <div className="dashboard-panel" style={{ padding: "var(--space-lg)" }}>
          <div style={{ display: "flex", justifyContent: "space-between", color: "var(--text-tertiary)", fontSize: 12 }}>
            <span>Hesitating at Checkout</span>
            <AlertTriangle size={16} style={{ color: "var(--accent-orange)" }} />
          </div>
          <div style={{ fontSize: 24, fontWeight: 700, marginTop: 8, color: "var(--text-primary)" }}>{hesitatingCount} Visitors</div>
          <div style={{ fontSize: 12, color: "var(--accent-orange)", marginTop: 4 }}>Needs Shipping / Discount Push</div>
        </div>

        <div className="dashboard-panel" style={{ padding: "var(--space-lg)" }}>
          <div style={{ display: "flex", justifyContent: "space-between", color: "var(--text-tertiary)", fontSize: 12 }}>
            <span>Total Live Telemetry</span>
            <ShieldAlert size={16} style={{ color: "var(--accent-red)" }} />
          </div>
          <div style={{ fontSize: 24, fontWeight: 700, marginTop: 8, color: "var(--text-primary)" }}>{sessions.length} Active</div>
          <div style={{ fontSize: 12, color: "var(--accent-red)", marginTop: 4 }}>Real-time database feed</div>
        </div>

        <div className="dashboard-panel" style={{ padding: "var(--space-lg)" }}>
          <div style={{ display: "flex", justifyContent: "space-between", color: "var(--text-tertiary)", fontSize: 12 }}>
            <span>Auto Interventions</span>
            <Activity size={16} style={{ color: "var(--accent-primary-light)" }} />
          </div>
          <div style={{ fontSize: 24, fontWeight: 700, marginTop: 8, color: "var(--text-primary)" }}>Active</div>
          <div style={{ fontSize: 12, color: "var(--accent-primary-light)", marginTop: 4 }}>Live micro-offer triggers ready</div>
        </div>
      </div>

      {/* Live Stream Panel */}
      <div className="dashboard-panel">
        <div className="dashboard-panel-header" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <h3 style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Activity size={18} style={{ color: "var(--accent-primary-light)" }} />
            Live Visitor Intent Radar &amp; Direct Actions
          </h3>
          <span style={{ fontSize: 12, color: "var(--text-tertiary)" }}>Connected to live store sessions</span>
        </div>

        <div className="dashboard-panel-body" style={{ padding: 0 }}>
          {sessions.length === 0 ? (
            <div style={{ padding: "var(--space-2xl)", textAlign: "center", color: "var(--text-tertiary)" }}>
              No active visitor sessions recorded yet. Active store chats and checkout sessions will appear here live!
            </div>
          ) : (
            sessions.map((session) => (
              <div key={session.id} style={{
                display: "flex", alignItems: "center", justifyContent: "space-between",
                padding: "var(--space-lg)", borderBottom: "1px solid var(--border-subtle)",
                gap: "var(--space-md)"
              }}>
                <div style={{ display: "flex", alignItems: "center", gap: "var(--space-md)" }}>
                  <div style={{
                    width: 48, height: 48, borderRadius: "var(--radius-md)",
                    display: "flex", alignItems: "center", justifyContent: "center",
                    fontWeight: 700, fontSize: 16,
                    background: session.score > 80 ? "rgba(0, 230, 118, 0.12)" : session.score > 60 ? "rgba(255, 145, 0, 0.12)" : "rgba(255, 82, 82, 0.12)",
                    color: session.score > 80 ? "var(--accent-green)" : session.score > 60 ? "var(--accent-orange)" : "var(--accent-red)",
                    border: `1px solid ${session.score > 80 ? "rgba(0, 230, 118, 0.3)" : session.score > 60 ? "rgba(255, 145, 0, 0.3)" : "rgba(255, 82, 82, 0.3)"}`
                  }}>
                    {session.score}%
                  </div>
                  <div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <strong style={{ fontSize: 14, color: "var(--text-primary)" }}>{session.name}</strong>
                      <span style={{
                        fontSize: 11, padding: "2px 8px", borderRadius: 10,
                        background: "var(--bg-glass)", border: "1px solid var(--border-subtle)", color: "var(--text-tertiary)"
                      }}>
                        {session.page}
                      </span>
                    </div>
                    <div style={{ fontSize: 12, color: "var(--text-tertiary)", marginTop: 4, display: "flex", gap: 12 }}>
                      <span>Cart: <strong style={{ color: "var(--text-secondary)" }}>{session.cartValue}</strong></span>
                      <span>•</span>
                      <span style={{ color: "var(--accent-primary-light)", fontWeight: 500 }}>{session.issue}</span>
                      <span>•</span>
                      <span>{session.time}</span>
                    </div>
                  </div>
                </div>

                <div>
                  {session.status === 'converted' ? (
                    <span className="badge badge-success" style={{ display: "flex", alignItems: "center", gap: 6, padding: "6px 12px" }}>
                      <CheckCircle2 size={14} /> Intervention Active
                    </span>
                  ) : (
                    <div style={{ display: "flex", gap: "var(--space-xs)" }}>
                      <button 
                        onClick={() => triggerIntervention(session, 'Free Shipping Popup')}
                        className="btn btn-primary btn-sm"
                      >
                        Offer Free Shipping
                      </button>
                      <button 
                        onClick={() => triggerIntervention(session, 'AI Dynamic Discount')}
                        className="btn btn-secondary btn-sm"
                      >
                        10% AI Coupon
                      </button>
                    </div>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}


