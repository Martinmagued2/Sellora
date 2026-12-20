"use client";

import { Moon, Sun } from "lucide-react";
import { useTheme } from "@/lib/theme/ThemeProvider";

/**
 * ThemeToggle — dark/light mode toggle button for the dashboard.
 * Persists to localStorage and respects prefers-color-scheme on first load.
 */
export default function ThemeToggle({ size = 36 } = {}) {
  const { theme, toggleTheme } = useTheme();
  const iconSize = size <= 30 ? 14 : 16;

  return (
    <button
      type="button"
      onClick={toggleTheme}
      title={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
      aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
      style={{
        background: "var(--bg-glass)",
        border: "1px solid var(--border-subtle)",
        color: "var(--text-secondary)",
        width: size,
        height: size,
        borderRadius: size <= 30 ? 7 : 10,
        cursor: "pointer",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        transition: "all 0.15s ease",
      }}
      onMouseEnter={(e) => {
        e.currentTarget.style.background = "var(--bg-glass-hover)";
        e.currentTarget.style.color = "var(--text-primary)";
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.background = "var(--bg-glass)";
        e.currentTarget.style.color = "var(--text-secondary)";
      }}
    >
      {theme === "dark" ? <Sun size={iconSize} /> : <Moon size={iconSize} />}
    </button>
  );
}
