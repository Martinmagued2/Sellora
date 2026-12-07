"use client";

import { createContext, useContext, useEffect, useCallback, useSyncExternalStore } from "react";

const ThemeContext = createContext({ theme: "dark", toggleTheme: () => {}, setTheme: () => {} });

const listeners = new Set();
function subscribe(callback) {
  listeners.add(callback);
  const onStorage = (e) => {
    if (e.key === "sellora-theme") callback();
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

function getClientTheme() {
  try {
    const saved = window.localStorage.getItem("sellora-theme");
    if (saved === "light" || saved === "dark") return saved;
    if (window.matchMedia("(prefers-color-scheme: light)").matches) return "light";
  } catch {
    // ignore
  }
  return "dark";
}

function getServerTheme() {
  return "dark";
}

function emitChange() {
  listeners.forEach((cb) => cb());
}

export function ThemeProvider({ children }) {
  const theme = useSyncExternalStore(subscribe, getClientTheme, getServerTheme);

  const setTheme = useCallback((next) => {
    const valid = next === "light" ? "light" : "dark";
    try {
      window.localStorage.setItem("sellora-theme", valid);
    } catch {
      // ignore
    }
    document.documentElement.setAttribute("data-theme", valid);
    emitChange();
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  const toggleTheme = useCallback(() => {
    const next = getClientTheme() === "dark" ? "light" : "dark";
    setTheme(next);
  }, [setTheme]);

  return (
    <ThemeContext.Provider value={{ theme, toggleTheme, setTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

export const useTheme = () => useContext(ThemeContext);
