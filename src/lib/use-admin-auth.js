"use client";

import { useState, useEffect } from "react";
import { createClient } from "@/lib/supabase/client";
import { useEffectiveAccount } from "@/lib/account-context";

/**
 * Client-side hook to check if the current logged-in user is an admin.
 * Reuses EffectiveAccountContext when inside the dashboard (0 extra network calls!),
 * and falls back to a direct check when used outside the dashboard.
 */
export function useAdminAuth() {
  const ctx = useEffectiveAccount();
  const hasContext = ctx && (ctx.effectiveAccountId !== null || ctx.isAdmin !== null);

  const [fallbackAdmin, setFallbackAdmin] = useState(null);
  const [fallbackLoading, setFallbackLoading] = useState(!hasContext);
  const [fallbackUserId, setFallbackUserId] = useState(null);

  useEffect(() => {
    if (hasContext) return;
    let cancelled = false;
    const checkAdmin = async () => {
      try {
        const supabase = createClient();
        const { data: { session } } = await supabase.auth.getSession();
        const user = session?.user || (await supabase.auth.getUser()).data?.user;

        if (!user || cancelled) {
          if (!cancelled) {
            setFallbackAdmin(false);
            setFallbackLoading(false);
          }
          return;
        }

        setFallbackUserId(user.id);
        const { data: account } = await supabase
          .from("accounts")
          .select("role")
          .eq("id", user.id)
          .maybeSingle();

        if (!cancelled) {
          setFallbackAdmin(account?.role === "admin");
        }
      } catch {
        if (!cancelled) setFallbackAdmin(false);
      } finally {
        if (!cancelled) setFallbackLoading(false);
      }
    };

    checkAdmin();
    return () => {
      cancelled = true;
    };
  }, [hasContext]);

  if (hasContext) {
    return {
      isAdmin: ctx.isAdmin,
      loading: ctx.loading,
      userId: ctx.user?.id || null,
    };
  }

  return {
    isAdmin: fallbackAdmin,
    loading: fallbackLoading,
    userId: fallbackUserId,
  };
}
