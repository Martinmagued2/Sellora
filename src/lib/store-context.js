"use client";

import { createContext, useContext, useState, useEffect, useCallback } from "react";

const StoreContext = createContext(null);

const STORAGE_KEY = "sellora_current_store_id";
const STORES_CACHE_KEY = "sellora_stores_cache_v1";

function getSavedStoreId() {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(STORAGE_KEY) || null;
  } catch {
    return null;
  }
}

function getCachedStores() {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.sessionStorage.getItem(STORES_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!parsed?.ts || Date.now() - parsed.ts > 5 * 60 * 1000) return [];
    return Array.isArray(parsed.stores) ? parsed.stores : [];
  } catch {
    return [];
  }
}

export function StoreProvider({ children }) {
  const initialStores = getCachedStores();
  const [currentStoreId, setCurrentStoreId] = useState(getSavedStoreId);
  const [stores, setStores] = useState(initialStores);
  const [loading, setLoading] = useState(initialStores.length === 0);

  const fetchStores = useCallback(async () => {
    try {
      const res = await fetch("/api/stores");
      if (res.ok) {
        const data = await res.json();
        const list = data.stores || [];
        setStores(list);
        try {
          window.sessionStorage.setItem(STORES_CACHE_KEY, JSON.stringify({ stores: list, ts: Date.now() }));
        } catch {
          // ignore
        }

        if (list.length > 0) {
          setCurrentStoreId((prev) => {
            if (prev && list.some((s) => s.id === prev)) return prev;
            const savedId = getSavedStoreId();
            const matched = savedId ? list.find((s) => s.id === savedId) : null;
            const selected = matched || list[0];
            try {
              window.localStorage.setItem(STORAGE_KEY, selected.id);
            } catch {
              // ignore
            }
            return selected.id;
          });
        }
      }
    } catch (e) {
      console.error("Failed to fetch stores:", e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      if (active) await fetchStores();
    })();
    return () => {
      active = false;
    };
  }, [fetchStores]);

  const switchStore = useCallback((storeId) => {
    setCurrentStoreId(storeId);
    try {
      window.localStorage.setItem(STORAGE_KEY, storeId);
    } catch {
      // ignore
    }
    window.dispatchEvent(new CustomEvent("store-changed", { detail: { storeId } }));
  }, []);

  const currentStore = stores.find((s) => s.id === currentStoreId) || null;

  const value = {
    currentStoreId,
    currentStore,
    stores,
    loading,
    switchStore,
    refreshStores: fetchStores,
  };

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useCurrentStore() {
  const ctx = useContext(StoreContext);
  if (!ctx) {
    return {
      currentStoreId: null,
      currentStore: null,
      stores: [],
      loading: true,
      switchStore: () => {},
      refreshStores: () => {},
    };
  }
  return ctx;
}
