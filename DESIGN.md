# Sellora Design System (`DESIGN.md`)

> Evolved brand direction for Sellora — a calm, tactile, merchant-first social-commerce operating system.

## 1. Brand Identity (Preserved & Elevated)
- **Brand Mark & Name**: Retain the existing Sellora geometric mark (`/logo.png`) and wordmark (`Sellora`).
- **Core Brand Palette**:
  - **Canvas**: Deep obsidian `#09090B` (Dark) / Warm alabaster `#F8F8FA` (Light)
  - **Surfaces**: Layered slate `#111216` & `#171920` (Dark) / Crisp paper `#FFFFFF` & `#F2F3F7` (Light)
  - **Brand Accent**: Sellora Indigo `#6366F1` (hover `#4F46E5`, soft tint `rgba(99, 102, 241, 0.12)`) — reserved strictly for primary actions, active navigation indicators, and focus rings.
  - **Semantic Status**: Emerald `#10B981` (paid/active), Amber `#D97706` (pending/warning), Rose `#E11D48` (error/critical), Slate `#64748B` (neutral).
- **Personality**: Confident, calm, editorial, and operational — inspired by real merchant ledgers and precision instruments rather than decorative SaaS templates.

## 2. Anti-Slop Rules (What We Explicitly Eliminate)
1. **No rainbow top-edge card glows** (`::before` neon gradient strips on stat cards).
2. **No orphan 6+1 stat card grids** with repetitive icon-in-a-colored-square boxes.
3. **No decorative sparkles, pulsing dots, or floating ambient orbs** inside operational workspace screens.
4. **No nested cards inside cards** when a crisp `1px` hairline divider (`border-bottom: 1px solid var(--border-subtle)`) communicates grouping more clearly.
5. **No arbitrary uppercase + wide tracking** on every label — use sentence case with weight and contrast for hierarchy.
6. **No excessive hover lift/glow** (`translateY(-4px)` + neon box-shadow) on static data cards — reserve motion for interactive controls (`120ms–160ms ease`).

## 3. Typography System
- **Primary Latin UI**: `Plus Jakarta Sans` / `Inter` (clean geometric legibility with warm human proportions), `Cairo` for Arabic RTL.
- **Numeric Precision**: `font-variant-numeric: tabular-nums` on all revenue figures, counts, percentages, timestamps, and table columns so numbers align vertically.
- **Scale**:
  - Page Title (`h1`): `22px`–`24px`, weight `600`, letter-spacing `-0.025em`, line-height `1.25`.
  - Section Title (`h2` / `h3`): `14px`–`15px`, weight `600`, letter-spacing `-0.01em`.
  - KPI Hero Number: `28px`–`32px`, weight `600`, `tabular-nums`, letter-spacing `-0.03em`.
  - Body: `13.5px`–`14px`, weight `400`, line-height `1.55`.
  - Supporting / Meta: `12px`–`12.5px`, color `var(--text-tertiary)`.

## 4. Layout & Composition Principles
- **Ledger-First Metrics**: Replace uniform floating KPI boxes with a unified **Metric Strip** (hairline-divided horizontal band with asymmetric primary highlight for Revenue + Orders, paired with compact operational indicators).
- **Asymmetric Workspace Grids**: Main operational content (`1.65fr`) paired with a quieter context/activity rail (`1fr`) rather than monotonous equal-column grids.
- **Intentional Density**: Generous outer page padding (`28px 32px` desktop, `16px` mobile), restrained panel padding (`20px 24px`), crisp `1px solid var(--border-subtle)` borders, `10px`–`12px` border radius (never overly bubbly `24px` pills on data panels).
- **Zero Layout Shift**: Reserve heights for charts and lists; use quiet shimmer skeletons rather than spinner-only blank screens where appropriate.

## 5. Component Standards
- **Panels (`.dashboard-panel`)**: Flat surface (`var(--bg-secondary)`), `1px solid var(--border-subtle)`, `border-radius: 12px`, no blur, no outer glow, no hover float.
- **Buttons**:
  - Primary: Solid `#6366F1` (hover `#4F46E5`), `8px` radius, crisp `13px` weight `500`, zero neon drop shadow.
  - Secondary: `var(--bg-tertiary)` with `1px solid var(--border-medium)`, subtle background shift on hover.
  - Ghost: Transparent with quiet hover surface.
- **Inputs & Selects**: Consistent `38px` height, `8px` radius, `1px solid var(--border-medium)`, subtle `#6366F1` focus ring, guaranteed dark/light native `<option>` contrast.
- **Navigation**: Left rail (`244px`) with quiet section headings, left-edge active indicator bar, and clean contrast between active and resting items.
- **Reduced Motion**: Respect `@media (prefers-reduced-motion: reduce)` globally.
