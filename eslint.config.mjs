import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";

const eslintConfig = defineConfig([
  ...nextVitals,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Non-app auxiliary directories
    "Sellora_mirror/**",
    "skills/**",
    "download/**",
    "upload/**",
    "tool-results/**",
    "agent-ctx/**",
    "references/**",
    "scripts/**",
    "supabase/**",
  ]),
]);

export default eslintConfig;
