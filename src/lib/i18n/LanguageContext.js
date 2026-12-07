"use client";

import { createContext, useContext, useEffect, useCallback, useSyncExternalStore } from "react";
import { en } from "./translations/en";
import { ar } from "./translations/ar";
import { fr } from "./translations/fr";

const translations = { en, ar, fr };

const LanguageContext = createContext({
  lang: "en",
  setLang: () => {},
  t: (key) => key,
  dir: "ltr",
});

const listeners = new Set();
function subscribe(callback) {
  listeners.add(callback);
  const onStorage = (e) => {
    if (e.key === "sellora-lang") callback();
  };
  if (typeof window !== "undefined") {
    window.addEventListener("storage", onStorage);
  }
  return () => {
    listeners.delete(callback);
    if (typeof window !== "undefined") {
      window.removeEventListener("storage", onStorage);
    }
  };
}

function getClientLang() {
  try {
    const saved = window.localStorage.getItem("sellora-lang");
    if (saved && translations[saved]) return saved;
  } catch {
    // ignore storage errors
  }
  return "en";
}

function getServerLang() {
  return "en";
}

function emitChange() {
  listeners.forEach((cb) => cb());
}

export function LanguageProvider({ children }) {
  const lang = useSyncExternalStore(subscribe, getClientLang, getServerLang);

  const setLang = useCallback((l) => {
    if (!translations[l]) return;
    try {
      window.localStorage.setItem("sellora-lang", l);
    } catch {
      // ignore
    }
    document.documentElement.setAttribute("dir", l === "ar" ? "rtl" : "ltr");
    document.documentElement.setAttribute("lang", l);
    emitChange();
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute("dir", lang === "ar" ? "rtl" : "ltr");
    document.documentElement.setAttribute("lang", lang);
  }, [lang]);

  const t = useCallback((key, fallback) => {
    return translations[lang]?.[key] || translations.en?.[key] || fallback || key;
  }, [lang]);

  const dir = lang === "ar" ? "rtl" : "ltr";

  return (
    <LanguageContext.Provider value={{ lang, setLang, t, dir }}>
      {children}
    </LanguageContext.Provider>
  );
}

export const useLanguage = () => useContext(LanguageContext);
