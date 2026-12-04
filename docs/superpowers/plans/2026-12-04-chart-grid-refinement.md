# Chart/grid refinement implementation plan

> Approved detailed request; execute within existing dirty workspace, preserve audit/price-alert work. Apply writing-plans/TDD/systematic-debugging; dispatch independent domains with explicit ownership, final independent review. No commits/push.

**Goal:** Repair generic stale/gapped candle display; unify expanded depth, persist independent venue filters, increase usable chart space and improve volume controls.

**Spec:** `docs/superpowers/specs/2026-12-04-chart-grid-refinement.md`.

**Architecture:** Keep shared market/owner workspace. Add optional workspace.marketExchanges without migration of existing values. Reuse shared chart data pipeline, no symbol-specific branches. Dedicated hook contains grid data; compact grid component owns presentation. Shared audio/slider keep mute semantics.

## Review focus

Real vs artificial gaps; late/revised complete bars; missing REST; offscreen/returning chart and WS subscription changes; depth applies to live/historical/one/four modes; venue persistence/default compatibility; compact layout at narrow widths; keyboard range endpoints and sound peak/clipping.

## Tasks

- [x] Diagnose chart discontinuities on public market rows for reported and additional instruments; RED fixture reproductions across both venues and 1m/3m/5m/15m. Fix shared pipeline and verify stale/reconnect/backfill/merge regressions without inventing candles. Owned chart history/data files plus focused tests.
- [x] Add optional workspace.marketExchanges; restore independent selections and two settings groups. Extract controlled `useMarketGrid(active,venue)` hook to `features/market-grid/use-market-grid.ts`. Rename former watchlist depth label to expanded charts; pass stored depth through all ExpandedInstrument/InstrumentPanel entry points. RED/GREEN persistence/depth browser/contract tests.
- [x] Compact MarketGrid markup/CSS and watchlist selector/table styling; remove informational chrome, inline metrics, grow canvas. Retain controls, tooltips, copy and chart opening; inspect desktop/mobile screenshots.
- [x] Raise shared sound amplitude and add shared VolumeSlider with exact 0/100 track endpoints. RED/GREEN audio and browser keyboard/mute tests plus visual inspection.
- [x] Integrate extracted hook with layout, run fresh-schema suite/typecheck/build/mocked + replay E2E, independent review and fixes. Preserve owner settings/alerts/drawings; update local instance after checks. Report exact diagnosis, changed files, reproduction commands and remaining network limits.
