# Price alerts implementation plan

> **For agentic workers:** Use focused parallel implementation for the independent server, Telegram and chart modules; coordinator owns shared contracts, ticker copying, shared audio and integration. Preserve all prior uncommitted audit changes. No commits or publication.

**Goal:** Copy tickers everywhere and deliver one-shot server price alerts, with chart/hotkey controls, separate audio preferences and optional Telegram.

**Architecture:** PostgreSQL stores levels and committed events. A service indexed by instrument observes the existing shared trade stream independently of screener selection. Telegram drains committed event destinations; frontend shares level state between charts and receives live event notifications with silent initial recovery.

**Tech stack:** Existing Node/TypeScript, PostgreSQL, Fastify/WS, React, lightweight-charts, Web Audio. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-04-price-alerts-design.md` (approved, with hotkey/orange dashed horizontal clarification).

## Constraints and review focus

- Existing owner data remains intact; use only `.env.scaling-test` for tests. Backup before new owner migration.
- First fresh trade after creation/rearm/restart/gap establishes a baseline; equality crossing is a trigger. Never infer crossings over missing data.
- Atomic one-shot event creation; exact decimals, late/duplicate handling, optimistic version checks.
- Pending Telegram events retain the destination from trigger time; disconnect cancels pending delivery to that connection. No real bot requests in automated tests.
- No catch-up audio after reconnection; mute/volume zero hold on every tab. Native dialogs must retain usable notifications and no nested buttons.

## 1. Server levels and events

Files: contracts `price-alerts.ts`, migration `008_price_alerts.sql`, `apps/server/src/price-alerts/{service,routes}.ts`, engine/supervisor/app integration.

- [x] Add failing unit/integration tests for crossing both ways/equality, first baseline, duplicate/late trades, restart/gap, exact decimal, concurrent firing, version conflict and auth.
- [x] Implement service `recover/list/create/update/remove/observe/reset/instrumentIds`, snapshot `{alerts,events,cursor}`, routes GET/POST price-alerts, PATCH/DELETE price-alerts/:id.
- [x] Index active levels by instrument; preserve observation outside screener filters through supervisor membership revision; bounded limits.
- [x] Publish `price-alert.created` and `price-alert.changed` after persistence. Committed event includes frozen Telegram destination and bounded retry metadata.
- [x] Run targeted tests RED→GREEN on isolated schema.

## 2. Telegram transport

Files: migration `009_telegram.sql`, `apps/server/src/telegram/{service,routes}.ts`, tests and env/deploy/docs integration.

- [x] Write failing mocked API tests for one-use expiring private-chat pairing, token change, offset handling, retry_after, persisted queue, disconnect and redaction.
- [x] Implement `TelegramService(pool,token)` with `status/link/disconnect/destination/start(signal)`. POST pairing and DELETE disconnect use existing CSRF protections.
- [x] Use Bot API long polling, safe error messages, bounded retries, permanent failure visibility, no real sends without explicit pairing.
- [x] Run targeted mocked tests; document actual manual BotFather setup and remaining real delivery check.

## 3. Shared chart and price notification UI

Files: `features/price-alerts/*`, DrawingTools/annotations/MarketChart, Settings, main, browser tests.

- [x] RED browser test: selectable tool/hotkey, orange dashed line shared across charts, precise input/edit/delete/rearm, Telegram unavailable state.
- [x] Implement provider consuming shared contracts and authenticated API, live events with cursor/ID dedup and silent snapshot/recovery. Poll state for changes from other devices.
- [x] Add `priceAlert` to drawing toolbar and configurable shortcuts, preserving ray/trend/rectangle behavior. Keep alert data separate from drawings.
- [x] Separate price toast/audio settings and Telegram connection UI. Mute and volume zero respected.
- [x] GREEN browser tests on isolated preview, then integration replay server.

## 4. Copy tickers and audio

Files: shared CopyTicker + notification-audio; existing chart headers, grid/watchlist/listings/toasts, SignalAlerts.

- [x] RED browser test for full ticker copy in both expanded modes and list rows without breaking selection; audio tests for volume/mute/new choices.
- [x] Shared copy control with success/failure feedback, no nested buttons. Retain row actions and avoid turning unrelated controls into copy targets.
- [x] Shared sound catalogue and amplitude playback helper; preserve old screener preferences, add volume and new bell/tone choices; remove forced sound when muted.
- [x] Targeted GREEN tests.

## 5. Integrate and release locally

- [x] Wire services in main; configure Telegram env in example/Compose without writing secrets.
- [x] Full fresh-schema suite, typecheck, isolated build, mocked browser and replay E2E; independent review and fixes.
- [x] Make verified local database backup, migrate and update local app only after checks; preserve rollback material. Verify page/health plus level trigger with isolated server.
- [x] Save report listing changes, reproduction commands and precise limits (real Telegram requires owner-created bot).


Execution complete for code/local update. Actual Telegram delivery remains pending network access and private-chat pairing; see final report. Native Node strip-only incompatibility caught and fixed with erasableSyntaxOnly. All previous audit changes retained; no commits/push.
