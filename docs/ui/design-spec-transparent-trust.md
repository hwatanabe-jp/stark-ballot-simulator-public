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

Centre the column, left-align text and wrap selectable monospace hashes.
Use system fonts. Checks show status text and icons. Category headings show icons and success counts,
with screen-reader-only status text. The panel colours the bundle download status text.
Narrow screens and enlarged text scroll vertically. [Global](../../apps/web/src/styles/globals.css) and
[layout styles](../../apps/web/src/components/LayoutProvider.css) own tokens and widths.

One knowledge panel follows flow content in `main` before the footer.
[LayoutProvider](../../apps/web/src/components/LayoutProvider.tsx) renders it except on Verify,
which renders its own from admitted verification data.
Resizing preserves disclosure state. Home and legal pages omit the panel and step navigation.
The [knowledge contract](./knowledge-panel.md) defines visibility and reset.
Navigation marks the current step and links to earlier ones. Once finalization succeeds, Aggregate redirects to Result.
Home prompts before reset. Path changes scroll to the top. Language changes set the document language.
Legal links use a new tab for active sessions or inaccessible storage, the same tab otherwise.

Vote choices use labelled native radio controls. A saved opening restores and locks the
choice for resubmission. Selecting a choice leaves the scroll position alone. Progress
advances when polling confirms completion. Disabled and submitting buttons suppress clicks.
Keyboard focus stays visible and disclosure buttons expose their expanded state.
Content appears at its final position and opacity. Spinners indicate real work and stop
under `prefers-reduced-motion`. See the [button styles](../../apps/web/src/components/ui/Button.css).

### Verification card

The [verification card](../../apps/web/src/components/verification/UnifiedVerificationCard.tsx)
shows the ready summary and download button above the categories. Rows align number, label, evidence kind and status.
Totals include optional checks. The [verification contract](../verification/README.md#検証-check-と-verdict-authority) owns the verdict,
STARK-dependent statuses, render readiness and observations. Loading, session loss and blocked direct access appear at page level.
Categories show operational stage errors. STARK start or polling timeouts replace the card with an alert.

After the sequence finishes, selecting a check opens its existing, route-permitted evidence
immediately below the row. Select it again to close it or select another check to switch.
S3 and S4 show the voter and bot tabs. Only the voter's tab is enabled.

## Component review with Storybook

Run `pnpm --filter @stark-ballot/web storybook` from the root and open `http://localhost:6006`.
`pnpm --filter @stark-ballot/web storybook:build` writes the preview to `.tmp/storybook-static`.
The [Vite config](../../apps/web/.storybook/vite.config.ts) sets the preview chunk warning limit. Both servers ignore `.tmp`.

Colocated `*.stories.tsx` use the real components and global CSS with synthetic data.
The [Storybook TypeScript project](../../apps/web/tsconfig.storybook.json) owns these sources.
Keep stories and preview imports outside the application browser graph. Review normal, disabled
and submitting buttons in both languages, and empty, selected, updated and long knowledge values.

[LayoutProvider tests](../../apps/web/src/components/LayoutProvider.test.tsx) check panel order and identity,
route filters, reset, scroll and language. [Playwright](../../tests/e2e/README.md) checks keyboard disclosure,
focus and horizontal overflow at 320 px. Preview builds check packaging. Vitest and Playwright test behavior.
