# UI design specification

The interface uses white space, black rules, a system sans-serif stack, and a small
amount of muted yellow for selected evidence. The current implementation is owned
by [globals.css](../../apps/web/src/styles/globals.css) and the adjacent component
styles. Tailwind remains the shared token and utility layer; component CSS owns
layouts whose structure is easier to review together.

## Content and verification

New product explanations, fields, numbers, notifications, and metrics require the
user's explicit approval before they appear, including in preview stories. Visual
changes reuse the existing translated content. Additional space is not a reason
to add information. The decorative ballot illustration on the home page has no
text, interactive role, or verification meaning.

**Never display Verified unless every required check passes.** The shared
[verification presentation policy](../../packages/verification/src/verification/verification-presentation-policy.ts)
owns eligibility. Mock or development receipts remain demo evidence. Layout,
colour, a check icon, story fixtures, and a completed animation cannot confer a
verification result.

The `pnpm dev` browser mock completes a requested verification synchronously with
`dev_mode` evidence. It preserves each tamper scenario's failing checks and never
qualifies for the fully verified label; it has no simulated verification delay.

## Composition and controls

Use a centred column, left-aligned text and wrapping, selectable monospace hashes.
System fonts support Japanese and English without remote requests. Text and icons
identify each status alongside its colour. Narrow screens and enlarged text scroll
vertically. [Global styles](../../apps/web/src/styles/globals.css) and
[component styles](../../apps/web/src/components/LayoutProvider.css) own tokens and widths.

[LayoutProvider](../../apps/web/src/components/LayoutProvider.tsx) places one knowledge panel
after the page content inside `main`, before the footer. Resizing preserves the panel's
disclosure state. Home and legal pages omit the panel and step navigation.
The [knowledge contract](./knowledge-panel.md) defines route visibility and reset.
Navigation marks the current step and lets users revisit completed steps. Returning home
through a completed step asks for reset confirmation. A path change scrolls to the top,
and a language change updates the document language. With an active session, legal links
open in another tab. They use the same tab without a session and another tab if storage is inaccessible.

Vote choices use labelled native radio controls. A saved opening restores and locks the
choice for resubmission. Selecting a choice leaves the scroll position alone. Progress
advances when polling confirms completion. Disabled and submitting buttons suppress clicks.
Keyboard focus stays visible and disclosure buttons expose their expanded state.
Content appears at its final position and opacity. Spinners indicate real work and stop
under `prefers-reduced-motion`. See the [button styles](../../apps/web/src/components/ui/Button.css).

### Verification card

The [verification card](../../apps/web/src/components/verification/UnifiedVerificationCard.tsx)
places the ready summary and the download action above the check categories. Each row aligns
its number, label, evidence kind and status. Category totals include optional items. The
[verification contract](../verification/README.md#検証-check-と-verdict-authority) owns the verdict,
STARK-dependent statuses, render readiness and observations. Initial loading, session loss
and blocked direct access appear at page level. Operational errors within a stage appear in its category.

After the sequence finishes, selecting a check opens its existing, route-permitted evidence
immediately below the row. Select it again to close it or select another check to switch.
S3 and S4 show the voter and bot tabs. Only the voter's tab is enabled.

## Component review with Storybook

Run `pnpm --filter @stark-ballot/web storybook` from the root and open `http://localhost:6006`.
`pnpm --filter @stark-ballot/web storybook:build` writes the standalone preview to
`.tmp/storybook-static`. [Storybook configuration](../../apps/web/.storybook/main.ts) owns
the preview build and its budget. Both development servers ignore `.tmp` output.

Colocated `*.stories.tsx` use the real components and global CSS with synthetic data.
The [Storybook TypeScript project](../../apps/web/tsconfig.storybook.json) owns these sources.
Keep stories and preview imports outside the application browser graph. Review normal, disabled
and submitting buttons in both languages, and empty, selected, updated and long knowledge values.

[LayoutProvider tests](../../apps/web/src/components/LayoutProvider.test.tsx) check panel
order and identity, route filters, reset, scroll and language. Use the [Playwright guide](../../tests/e2e/README.md)
for keyboard access, focus, wrapping and overlap at actual viewport sizes. Component preview
builds check packaging. Vitest and Playwright exercise behavior.
