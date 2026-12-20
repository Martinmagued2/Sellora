"use client";

import { createContext, useContext, useState, useEffect, useCallback } from "react";
import { createClient } from "@/lib/supabase/client";

const EffectiveAccountContext = createContext(null);
const CACHE_KEY = "sellora_effective_account_v1";

function readCache() {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    // 5-minute TTL for instant hydration while live refresh runs in background
    if (!parsed?.ts || Date.now() - parsed.ts > 5 * 60 * 1000) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeCache(payload) {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(CACHE_KEY, JSON.stringify({ ...payload, ts: Date.now() }));
  } catch {
    // ignore storage quota errors
  }
}

export function clearEffectiveAccountCache() {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(CACHE_KEY);
  } catch {
    // ignore
  }
}

/**
 * Resolves and caches the authenticated user, effective account ID, role,
 * admin flag, and account metadata ONCE for the entire dashboard.
 *
 * - Hydrates immediately from sessionStorage so pages start fetching at 0ms.
 * - Uses getSession() (0ms local read) + a single parallel Promise.all for
 *   team_members + accounts instead of cascading getUser() round-trips.
 */
export function EffectiveAccountProvider({ children }) {
  const cached = readCache();
  const [effectiveAccountId, setEffectiveAccountId] = useState(cached?.effectiveAccountId || null);
  const [role, setRole] = useState(cached?.role || "owner");
  const [user, setUser] = useState(cached?.user || null);
  const [account, setAccount] = useState(cached?.account || null);
  const [isAdmin, setIsAdmin] = useState(cached?.isAdmin ?? null);
  const [loading, setLoading] = useState(!cached?.effectiveAccountId);

  const resolve = useCallback(async () => {
    const supabase = createClient();
    try {
      // getSession() reads the verified JWT from local storage in <1ms (0 network calls)
      const { data: { session } } = await supabase.auth.getSession();
      let authUser = session?.user || null;

      // Only hit remote getUser() if no local session exists
      if (!authUser) {
        const { data } = await supabase.auth.getUser();
        authUser = data?.user || null;
      }

      if (!authUser) {
        clearEffectiveAccountCache();
        setUser(null);
        setEffectiveAccountId(null);
        setAccount(null);
        setIsAdmin(false);
        setLoading(false);
        return;
      }

      setUser(authUser);

      // Run team_members and own account metadata queries in parallel (1 round-trip instead of 3+)
      const [teamRes, ownAcctRes] = await Promise.all([
        supabase
          .from("team_members")
          .select("account_id, role, invite_status")
          .eq("user_id", authUser.id)
          .eq("invite_status", "accepted")
          .maybeSingle(),
        supabase
          .from("accounts")
          .select("id, role, plan, plan_status, subscription_ends_at, trial_ends_at, logo_url, business_name, currency")
          .eq("id", authUser.id)
          .maybeSingle(),
      ]);

      const teamMember = teamRes?.data;
      const ownAcct = ownAcctRes?.data || null;
      let resolvedAcctId = authUser.id;
      let resolvedRole = "owner";
      let resolvedAccount = ownAcct;

      if (teamMember?.account_id) {
        resolvedAcctId = teamMember.account_id;
        resolvedRole = teamMember.role || "agent";
        if (resolvedAcctId !== authUser.id) {
          const { data: ownerAcct } = await supabase
            .from("accounts")
            .select("id, role, plan, plan_status, subscription_ends_at, trial_ends_at, logo_url, business_name, currency")
            .eq("id", resolvedAcctId)
            .maybeSingle();
          if (ownerAcct) resolvedAccount = ownerAcct;
        }
      }

      const resolvedIsAdmin = ownAcct?.role === "admin";
      const compactUser = {
        id: authUser.id,
        email: authUser.email,
        user_metadata: authUser.user_metadata,
      };

      setEffectiveAccountId(resolvedAcctId);
      setRole(resolvedRole);
      setAccount(resolvedAccount);
      setIsAdmin(resolvedIsAdmin);

      writeCache({
        effectiveAccountId: resolvedAcctId,
        role: resolvedRole,
        user: compactUser,
        account: resolvedAccount,
        isAdmin: resolvedIsAdmin,
      });
    } catch (e) {
      console.error("[EffectiveAccount] Error:", e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      await Promise.resolve();
      if (active) await resolve();
    })();

    const supabase = createClient();
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT" || !session?.user) {
        clearEffectiveAccountCache();
        setUser(null);
        setEffectiveAccountId(null);
        setAccount(null);
        setIsAdmin(false);
      } else if (event === "SIGNED_IN" || event === "USER_UPDATED") {
        resolve();
      }
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, [resolve]);

  return (
    <EffectiveAccountContext.Provider
      value={{ effectiveAccountId, role, user, account, isAdmin, loading, refreshAccount: resolve }}
    >
      {children}
    </EffectiveAccountContext.Provider>
  );
}

export function useEffectiveAccount() {
  const ctx = useContext(EffectiveAccountContext);
  if (!ctx) {
    return {
      effectiveAccountId: null,
      role: "owner",
      user: null,
      account: null,
      isAdmin: null,
      loading: true,
      refreshAccount: () => {},
    };
  }
  return ctx;
}
