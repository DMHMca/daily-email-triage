# Material Design 3 (Material You) Guidelines for Pixel & Mobile Web Apps

Use these guidelines as the default design and UX foundation when building mobile-first web apps and PWAs intended for Google Pixel phones (and desktop browsers).

> Official Google Reference: [Material Design 3 Guidelines (m3.material.io)](https://m3.material.io/) · [M3 Adaptive List-Detail Pattern](https://m3.material.io/foundations/layout/canonical-layouts/list-detail) · [M3 Navigation Bar](https://m3.material.io/components/navigation-bar/overview)

---

## 1. Layout Architecture (No Stacked Forms)
- **Canonical List-Detail Pattern:** On mobile viewports, never stack multi-field forms or dense button bars inside every card of a scrolling feed. Show a clean, scannable **List** view; tapping an item opens a dedicated **Full-Screen Detail / Editor** view with a top-left `←` back button.
- **Compact Top App Bar:** Keep the top bar single-row (`56–64px` high): App title on the left, at most 2 compact icon/pill actions on the right (e.g., Sync and Settings). Never stack status banners, multi-row toolbars, and tab grids into the sticky header.
- **Bottom Navigation Bar:** Place primary destinations (3–5 items max) in a fixed M3 Bottom Navigation Bar with an active pill indicator (`#c2e7ff` / `secondaryContainer`) and short 1-word labels.
- **Edge-to-Edge & Safe Areas:** Respect `env(safe-area-inset-top)` and `env(safe-area-inset-bottom)` so content never collides with Pixel gesture bars or status bars.

## 2. Tonal Surface Hierarchy (No Heavy Borders or Drop Shadows)
Material 3 separates layers using **tonal color shifts** rather than dark borders or heavy shadows:
- **Canvas (`surface`):** Pure clean white (`#ffffff`) for the main page background.
- **Tonal Containers (`surfaceContainerLow` / `surfaceContainer`):** Soft cool tint (`#f3f6fc` or `#eaf0f9`) for stat tiles, summary callouts, navigation bar, and grouped cards — with `0px` or ultra-subtle borders.
- **Primary Accent (`primary`):** Crisp Material Blue (`#0b57d0`) for the single most important action on screen (e.g., **Send**).
- **Primary Tonal (`secondaryContainer`):** Soft sky tint (`#d3e3fd` / `#c2e7ff` with `#001d35` ink) for secondary pills, active nav indicators, and FABs.
- **Corner Radius:** Generous rounded shapes — `16px`–`24px` for cards/sheets/callouts, `999px` (full pill) for buttons, chips, and active nav indicators.

## 3. Information Density & Anti-Clutter Rules
- **No Decorative Sender Avatars:** Do not add circular initial icons (`SJ`, `DM`, etc.) next to list rows unless real photos are available — they waste ~52px of horizontal width on a phone screen and add zero information. Give full width to sender name, subject, and preview.
- **Clear Typography Scale:** Use clean sans-serif typography (`Roboto`, `Plus Jakarta Sans`, or system-ui) — never decorative serifs for mobile utility UI. Maintain clear visual hierarchy:
  - Row title / Sender: `14px`–`15px` semibold (`#1b1b1f`)
  - Subject / Secondary line: `13px`–`14px` medium (`#1b1b1f` or `#444746`)
  - Metadata / Timestamp: `11px`–`12px` muted (`#5e6368`)
- **Action Restraint:** Show at most 1 primary filled pill button per screen. Secondary actions use tonal pills or subtle text/icon buttons.

## 4. Mobile Writing & Editing Ergonomics
- **Generous Writing Canvas:** Text editors for composing replies or notes should have comfortable height (`min-height: 220px`, `line-height: 1.55`), `16px` font size (prevents iOS/Android auto-zoom on focus), `spellcheck="true"`, and appropriate `lang` (e.g., `en-GB`).
- **Automate Repetitive Boilerplate:** Automatically handle greetings and signatures at send/save time if omitted, while letting the user edit them freely if desired.
- **Make Audit / Filtered Views Actionable:** Whenever an app filters or excludes items for transparency, always provide a one-tap action to promote/restore and act on any excluded item — never make filtered lists dead-end read-only logs.

## 5. Implementation Checklist for AI Coding Agents
Before finishing any mobile web UI, verify:
1. Does the main screen look clean and scannable on a `390×844` Pixel viewport with zero horizontal overflow?
2. Is navigation in a bottom M3 bar rather than a cramped top tab grid?
3. Are forms/editors isolated in a dedicated detail view or bottom sheet rather than repeated inside list cards?
4. Are borders/shadows minimal, relying on tonal `#f3f6fc` surfaces and pill buttons?
5. Are all touch targets at least `44×44px`?
