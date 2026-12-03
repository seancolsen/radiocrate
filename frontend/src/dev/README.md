# Dev-only pages and seams

Nothing here reaches production: `vite build` bundles only `index.html`, so the
extra HTML entry points below exist only under `bun run dev`.

| Page                       | Run (from `frontend/`) | What it's for                                                                              |
| -------------------------- | ---------------------- | ------------------------------------------------------------------------------------------ |
| `/kitchen-sink.html`       | `bun run kitchen-sink` | Every piece of UI that carries color, light and dark side by side                          |
| `/mockup.html`             | `bun run mockup`       | The whole app in miniature, for colors that only appear in context                         |
| `/harness.html?story=<id>` | `bun run dev`          | One component in one state, over a stubbed backend. The visual snapshots render through it |

If `bun run dev` is already running, open the page on that server instead
(`http://localhost:5173/kitchen-sink.html`, or whatever port Vite reports).
None of them needs the backend.

## Kitchen sink: tuning the colors

The kitchen sink puts every piece of UI that carries color on one screen, so
you can tune the palette. Plain grayscale chrome is left out.

| URL                              | Shows                                           |
| -------------------------------- | ----------------------------------------------- |
| `/kitchen-sink.html`             | Light and dark side by side, scrolling together |
| `/kitchen-sink.html?theme=light` | Light only, full width                          |
| `/kitchen-sink.html?theme=dark`  | Dark only, full width                           |

On it:

- **Tokens:** a swatch for each color token in [`app.css`](../app.css) other
  than the grays, with its current value.
- **Field labels:** one record-editor label per field kind (text, number, uuid,
  timestamp, boolean, other, link, records), each plain and focused, plus the
  "modified" star.
- **Buttons:** text buttons (primary, disabled, danger, bordered, plain), icon
  buttons, and the builder's split buttons (on, off, with a problem).
- **Inputs:** checkboxes, text inputs, a select, the record editor's editing
  box, and Querydown editors with and without a problem, plus a highlighted
  display section.
- **Menus:** plain, disabled and danger rows, and checkbox and radio rows.
- **Presets, embedded records, and the drag chip.**
- **Timeline manager:** its waveform canvas, with the selected track, another
  track and audio that no track covers.
- **Banners and messages:** the update and error bars, the record editor's
  failed-save strip, a query diagnostic, and accent and danger text.

Edit a color in `app.css` and both themes update in place, without a reload,
keeping whatever you've clicked or typed. The swatches and the canvas-painted
grid refresh too. A visual snapshot per theme
(`tests/visual/kitchenSink.spec.ts`) covers the whole page, so a palette change
anywhere on it shows as a screenshot diff.

### Keeping it current

- **New UI with color:** add it to [`KitchenSink.tsx`](kitchenSink/KitchenSink.tsx),
  or to [`Mockup.tsx`](mockup/Mockup.tsx) if it needs store state to appear.
  Then run `bun run test:visual` and update the baselines.
- **New color token:** add its name to `TOKENS` in `KitchenSink.tsx` so it gets
  a swatch.
- **Copied class strings:** most entries are the real components. The text
  buttons, text input and select are the exception: the app only has them as
  class strings repeated across its modals, and the kitchen sink keeps its own
  copy. A change to those class strings has to be copied over by hand.

## Mockup: the app in miniature

A miniature of the whole app (tab bar, a toolbar with an open filter holding a
problem, the results grid, the record editor and the now-playing bar), light
and dark side by side, with the same `?theme=` URLs as the kitchen sink. It
shows the colors that only appear in context: the grid's artist pills, the
selected row, the playing row's ring and the active tab.

It runs the real components and stores over the harness's stand-in for the API
([`harness/mockApi.ts`](harness/mockApi.ts)), seeded from the harness fixtures.
It deliberately has **no visual snapshot**: a full-app screenshot would churn
with every layout change.

## How the themed pages work

- [`kitchen-sink.html`](../../kitchen-sink.html) and
  [`mockup.html`](../../mockup.html) load their `main.tsx`, which hands the page
  to the shared shell in [`themedPage.tsx`](themedPage.tsx).
- Side by side is two iframes of the same page, `?theme=light` and
  `?theme=dark`. Each sets `data-theme` on its own document, the attribute the
  app's theme setting writes, so portals, menus and the canvas grid see exactly
  one theme each. Each iframe reports its height to the frame around it, so the
  page scrolls as one.
- The shell gives each page its own stores, which keep their preferences in
  memory rather than `localStorage`, so the pages can't disturb the dev app's
  open tabs and settings on the same origin.

## The component harness

[`harness/`](harness/) serves one story at a time at `/harness.html?story=<id>`.
A story ([`harness/stories.tsx`](harness/stories.tsx)) is a component, the props
or store state it's about, and the size of its stage. The backend is stubbed
([`harness/mockApi.ts`](harness/mockApi.ts)), so a story needs no route mocking.
How to write a snapshot test against one is in
[`tests/README.md`](../../tests/README.md).

## Seeding the real app

[`seed.ts`](seed.ts) reads URL parameters on startup to put the assembled app
in a known state (open tabs, canned results, a dialog open), and `?expose=1`
puts a store facade on `window.__appStore` for tests. The parameters are listed
in [`frontend/README.md`](../../README.md#seeding-ui-state-without-a-backend).
