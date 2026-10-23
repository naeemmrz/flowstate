# Theme: Graphite and Slate

Tokens live in `packages/ui/src/design-system/tokens.css`. Chrome uses tokens only; data colours (Okabe-Ito, viridis, gate colours) are the exception.

| Token | Graphite (dark) | Slate (light) |
|---|---|---|
| --fs-bg / bg-elev / bg-sunken / bg-rail | #15181c / #1c2026 / #0f1114 / #111417 | #f4f5f7 / #ffffff / #e9ebee / #eef0f3 |
| --fs-fg / fg-muted / fg-faint | #e8eaed / #a2a9b3 / #858d98 | #1a1d21 / #545b66 / #616974 |
| --fs-border / border-strong | #2a2f36 / #3b424b | #dcdfe4 / #c3c8d0 |
| --fs-accent / accent-hover / accent-fg / accent-soft | #4cc3dc / #63d0e6 / #0b1a1f / #173039 | #0f6f8f / #0c5c77 / #ffffff / #dcecf2 |
| --fs-selection | #1f2a33 | #e3eef3 |
| --fs-success / warning / danger | #6fcf8e / #e2b24a / #ef6f7d | #2a7230 / #9a5b00 / #b3261e |
| --fs-plot-bg / plot-dot / plot-grid | #0b0d10 / #d6dae0 / #23282e | #ffffff / #1a1d21 / #e6e8ec |

## Accent rule

The accent is for primary buttons, focus rings, the active rail item (icon and a 2 px left bar), selected toggles, links and the active plot frame. It is not for whole selected rows (use `--fs-selection` with normal `--fs-fg`), headings or borders.

## Layering

sunken (rail, status bar, gutters) < bg (panels) < elev (cards, dialogs, popovers, inspector sections). Borders are 1 px `--fs-border`. No glows or shadows on buttons; dialogs and popovers use `--fs-shadow`. Toolbars are transparent on bg with a bottom border. Buttons: elev with a border; primary is accent on accent-fg, hover via `--fs-accent-hover` or `color-mix`. Inputs: sunken background, `--fs-border`, accent focus ring. Alpha tints use `color-mix(in srgb, var(--fs-accent) N%, transparent)`.

## Plot chrome

Axis text `--fs-fg-muted`, ticks `--fs-border-strong`, frame `--fs-border`, active frame 1.5 px accent. The plot canvas is the darkest (Graphite) or brightest (Slate) surface. The layout canvas page is white paper in both themes.

## Contrast

`themes.test.ts` checks WCAG AA: fg on bg/elev/sunken/selection at least 7:1, fg-muted on bg 4.5:1, fg-faint on bg 4.5:1, accent-fg on accent 4.5:1, accent on bg 3:1.
