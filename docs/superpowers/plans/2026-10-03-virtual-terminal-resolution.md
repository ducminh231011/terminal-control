# Virtual Terminal Resolution and Scale Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task with verification checkpoints.

**Goal:** Add browser-local virtual-resolution, scale, aspect, and fit controls that produce real xterm dimensions without changing the existing PTY/WebSocket protocol or terminal layout architecture.

**Architecture:** Extend the existing `TerminalDisplayPreferences` model with conceptual virtual display settings. Pure helpers normalize/clamp these values and derive a preferred terminal grid/font request; `TerminalView` continues to let xterm.js/`FitAddon` determine the actual rendered grid and sends only those actual columns/rows to the PTY. The settings panel reports both the conceptual virtual profile and the measured xterm result.

**Tech Stack:** React 19, TypeScript, xterm.js 5, `@xterm/addon-fit`, Vitest-free Node helper tests, existing Vite build.

**Spec:** User request for Feature C — Virtual Resolution / Scale / Aspect Ratio.

## Global Constraints

- Do not modify Tailscale Serve, Niri, Docker, the agent, tmux, or the WebSocket protocol.
- Preserve existing mobile/desktop sizing, density, scrollback, function keys, PTY behavior, and active-client resize policy.
- Keep preferences browser/device-local and do not store credentials.
- Never use CSS/canvas transforms that distort xterm cells.
- PTY/tmux always receive measured xterm `cols`/`rows`, never virtual pixel dimensions.
- Create one logical local commit only after fresh verification.

---

### Task 1: Extend the display preference model and pure calculations

**Files:**
- Modify: `web/src/terminalDisplay.ts`
- Test: `scripts/test-terminal-display.mjs`

**Interfaces:**
- Add `ScalePreset`, `VirtualResolutionPreset`, and preference fields for virtual resolution, custom virtual dimensions, scale, lock-aspect, and fit-to-screen.
- Add exported definitions for the supported scale/resolution options.
- Add pure helpers that normalize preferences, derive a virtual pixel aspect/target, and return a preferred grid request without ever returning pixel dimensions as PTY rows/columns.

- [ ] **Step 1: Write failing helper assertions** for scale ordering, resolution ordering, supported aspect ratios, lock-aspect width/height derivation, and clamping invalid values.
- [ ] **Step 2: Run `node --experimental-strip-types scripts/test-terminal-display.mjs`** and confirm the new assertions fail for missing fields/helpers.
- [ ] **Step 3: Implement the preference types, constants, normalization, and grid-request helpers** while preserving backward compatibility for stored pre-Feature-C JSON.
- [ ] **Step 4: Run the helper test again** and confirm all calculations pass, including the invariant that derived dimensions are plausible terminal grids rather than virtual pixels.

### Task 2: Wire virtual scale into real xterm fitting

**Files:**
- Modify: `web/src/App.tsx`

**Interfaces:**
- `TerminalDisplaySettings` receives the extended preference model and renders the new controls.
- `TerminalView.applyDisplayPreferences()` uses the pure helper request to choose real xterm font sizing and target shape, then calls `FitAddon.fit()` and reports measured `terminal.cols`/`terminal.rows`.

- [ ] **Step 1: Add settings update paths** for resolution, scale, aspect, lock-aspect, fit-to-screen, custom virtual dimensions, and optional custom grid/font fields.
- [ ] **Step 2: Add a compact virtual-display summary** showing Virtual, Aspect, Scale, Actual, and Font while retaining the existing density/grid controls and reset behavior.
- [ ] **Step 3: Update `applyDisplayPreferences()`** so scale changes use real xterm font size/cell metrics; target-grid mode searches safe font sizes and uses FitAddon output as the only authoritative PTY size.
- [ ] **Step 4: Keep preference updates debounced through the existing resize scheduler** and ensure no WebSocket reconnect or resize loop is introduced.
- [ ] **Step 5: Run client typecheck/build** and fix only Feature-C compile or integration issues.

### Task 3: Preserve compact responsive UX and document the behavior

**Files:**
- Modify: `web/src/styles.css`
- Modify: `docs/ARCHITECTURE.md`

- [ ] **Step 1: Add only the CSS needed** for compact virtual-display controls, number inputs, checkboxes, and mobile-safe wrapping/overflow; leave the existing terminal viewport and toolbar layout unchanged.
- [ ] **Step 2: Document that virtual resolution is conceptual**, scale changes real xterm font metrics, and the measured xterm grid is the PTY/tmux size.
- [ ] **Step 3: Verify no page-level horizontal overflow is introduced by the new settings controls.**

### Task 4: End-to-end validation and one commit

**Files:**
- No additional source files unless validation exposes a Feature-C defect.

- [ ] **Step 1: Run `node --experimental-strip-types scripts/test-terminal-display.mjs`.**
- [ ] **Step 2: Run `npm --prefix web run typecheck`.**
- [ ] **Step 3: Run `npm --prefix web run build`.**
- [ ] **Step 4: Run `make test` and `./scripts/test-pty` when the local stack is available; do not restart unrelated services.**
- [ ] **Step 5: Inspect the final diff/status to ensure `.env`, credentials, runtime state, and build artifacts are excluded.**
- [ ] **Step 6: Create exactly one local commit titled `feat: add virtual terminal resolution and scale controls`.**
- [ ] **Step 7: Re-check `git status --short` and record that nothing was pushed.**
