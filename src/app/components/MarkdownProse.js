"use client";

import React from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

export default function MarkdownProse({ content }) {
  return (
    <div style={{ fontSize: "15px", color: "#cbd5e1", lineHeight: 1.8 }}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          h2: ({ children }) => (
            <h2 style={{ fontSize: "22px", fontWeight: 800, color: "#fff", marginTop: "28px", marginBottom: "12px" }}>
              {children}
            </h2>
          ),
          h3: ({ children }) => (
            <h3 style={{ fontSize: "18px", fontWeight: 700, color: "#fff", marginTop: "24px", marginBottom: "10px" }}>
              {children}
            </h3>
          ),
          p: ({ children }) => (
            <p style={{ marginTop: 0, marginBottom: "14px", color: "#cbd5e1" }}>
              {children}
            </p>
          ),
          ul: ({ children }) => (
            <ul style={{ marginTop: 0, marginBottom: "16px", paddingLeft: "22px", display: "flex", flexDirection: "column", gap: "8px" }}>
              {children}
            </ul>
          ),
          li: ({ children }) => (
            <li style={{ color: "#cbd5e1" }}>{children}</li>
          ),
          strong: ({ children }) => (
            <strong style={{ color: "#f8fafc", fontWeight: 700 }}>{children}</strong>
          ),
          code: ({ children }) => (
            <code style={{
              background: "rgba(99, 102, 241, 0.16)",
              color: "#a5b4fc",
              padding: "2px 6px",
              borderRadius: "6px",
              fontSize: "13px",
              fontFamily: "monospace",
            }}>
              {children}
            </code>
          ),
          a: ({ href, children }) => (
            <a href={href} style={{ color: "#818cf8", textDecoration: "underline" }}>
              {children}
            </a>
          ),
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
