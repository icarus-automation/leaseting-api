# Reports Module — Implementation Context

**Purpose.** Enough context to add the next report without re-deriving the module's conventions or re-litigating decisions already made. Read this first, then inspect the two or three files it points you at. Do not invent new patterns where one is named below.

The module spans both repositories:

- Backend — `lease-linq-v2-backend/src/modules/reports/`
- Frontend — `lease-linq-v2/src/app/modules/reports/`

Last verified: 5 Aug 2026 · backend 183 tests, frontend 45 tests, both suites green.

---

## Current state

**23 reports listed in the catalog. 5 are live. 18 are unbuilt and say so on the card.**

| Report | Route | Endpoint |
|---|---|---|
| Portfolio Overview | `/reports/portfolio-overview` | `GET /reports/collections`, `/aging`, `/occupancy` |
| Revenue by Tenant — Detail | `/reports/revenue-by-tenant` | `GET /reports/revenue-by-tenant` |
| A/R Aging — Summary | `/reports/ar-aging-summary` | `GET /reports/ar-aging/summary` |
| A/R Aging — Detail | `/reports/ar-aging-detail` | `GET /reports/ar-aging/detail` |
| Delinquency & Reminders | `/reports/delinquency` | `GET /reports/delinquency` |

Supporting action: `POST /bills/:id/remind` — manual SMS chase, lives in the **bills** module, not here.

`/reports` itself is the catalog page, not a report.

---

## The catalog is the source of truth

`lease-linq-v2/src/app/modules/reports/report-catalog.ts` is a single array. **A report ships by changing `route` from `null` to its path.** Nothing else gates visibility.

```ts
{ key, title, summary, group, icon, route: string | null, blockedBy?, keywords }
```

- `key` is persisted in localStorage favorites — **never renumber or reuse one.**
- `blockedBy` names the feature standing in the way, so "Soon" is never taken on faith. Leave it absent when the report is merely unbuilt rather than blocked. Current values: `Expenses`, `Expenses, Owners`, `Deposit tracking`, `Parking app integration`.
- `keywords` carries old names and jargon so search still finds a renamed report (e.g. "sales by customer details" → Revenue by Tenant).

Seven groups: Business Overview, Revenue, Who Owes You, Portfolio & Leases, Utilities, Documents & Audit, Parking.

---

## Adding a report — the recipe

Follow the A/R Aging pair; it is the most complete example.

**Backend**

1. `dto/<name>-query.dto.ts` — class-validator DTO. The global pipe runs `whitelist` + `forbidNonWhitelisted`, so an unknown query param is already a 400. Give every optional filter a documented default.
2. `<name>.util.ts` — **all shaping and arithmetic, pure and exported.** No Prisma, no DI.
3. `<name>.util.spec.ts` — test the util, not the service. This is where the domain rules get pinned.
4. `<name>.service.ts` — queries via `TenantPrismaService`, then hands rows to the util.
5. Register the service in `reports.module.ts`, add the `@Get` to `reports.controller.ts`.

**Frontend**

6. Types into `core/models/report.types.ts` (mirror the backend interfaces).
7. Method on `modules/reports/services/reports.service.ts`.
8. `pages/<name>/<name>.ts` + `.html`.
9. Lazy route in `reports.routes.ts`, flip `route` in `report-catalog.ts`, add an entry to `shared/ui/command-palette/command-palette.ts`.

### Why the util/service split

Every report's interesting logic is pure: bucketing, grouping, subtotalling, attribution. Keeping it out of the service means it is tested without a database and cannot drift when the query changes. `receivables.util.ts` and `delinquency.util.ts` are the pattern; `reports.service.ts` (the older collections/aging/occupancy trio) predates it and inlines its logic — don't copy that one.

---

## Conventions already established

**Money crosses the wire as a string.** Prisma `Decimal` serialises to a string; keep it that way end to end and format at the last moment. Sum with `new Prisma.Decimal()`, emit with `.toFixed(2)`. Never `Number()` a running total.

**Dates.** `@db.Date` columns come back as **UTC midnight**. Format them with `toDateOnly()` from `report-format.util.ts` — anything local-time shifts them a day west of UTC and silently moves rows across the window boundary of the report filtering them. On the frontend the opposite applies: a date the user picked in a picker is their local calendar day, so `as-of.util.ts#toIsoDate` formats with local-time `date-fns` `format`.

**Deterministic ordering.** Every report sorts with an explicit tie-break (usually an id). Two identical runs must produce byte-identical output or nobody can reconcile one export against another.

**Derive, don't recompute.** `buildAgingSummary()` is built *from* `buildAgingDetail()` and strips the rows. A summary whose grand total disagrees with its own detail is worse than no summary, and deriving makes that class of bug impossible. Do the same for any future summary/detail pair.

**Filter server-side when it changes a total.** The aging `bucket` filter narrows the *input rows*, so every subtotal and count downstream is computed from exactly what the reader sees. Never filter client-side above a totals strip.

**Print is the export.** There is no separate PDF renderer. `styles.css` has an `@media print` block that unwinds the fixed `100dvh` app shell (without it you print exactly one viewport). Any new report must survive it: mark filter bars and buttons `print:hidden`, and let `<app-report-header>`'s `caption` carry the window/basis so a printed page states what it covers.

**CSV is built client-side from the loaded rows**, so the export can never disagree with the table. `csv-export.util.ts` handles escaping and writes a UTF-8 BOM so Excel reads it correctly.

**Shared pieces — use them, don't re-roll.**

| Piece | Path |
|---|---|
| `ReportHeader` | `components/report-header/` — breadcrumb, title, print caption, toolbar slot |
| `AsOfFilter` | `components/as-of-filter/` — preset + date pair, host is `display:contents` so it drops into any grid |
| `ReportFiltersService` | `services/report-filters.service.ts` — property options, loaded once per session and shared |
| `StatusBadge` | `shared/ui/status-badge/` — the app's status chip; do not hand-roll pills |
| `Skeleton` | `shared/ui/skeleton/` — `variant="row"` for tables |

Every report ships four states: skeleton, error banner with Retry, teaching empty state, content.

---

## Domain rules encoded in code

Contradicting these in a new report will produce two surfaces that disagree about the same money.

**Aging is a point-in-time snapshot, not a range.** Every other report takes `from`/`to`; aging takes a single `asOf`. As of a past date it excludes payments recorded after it *and* bills entered after it — "as the books stood that day, not as we later learned they should have". Future dates are refused. This is what makes a month-end run tie out.

**Buckets** are `current` (not yet due) / `1-30` / `31-60` / `61-90` / `90+`, days past the due date. `current` is deliberately in the same table so one report answers both "how much are we owed" and "how much is late"; `overdue` is the total less `current`.

**The candidate query is deliberately narrow.** A bill was open on `asOf` only if it is open now, or if the money that closed it arrived afterwards. For `asOf = today` that collapses to an indexed lookup on unpaid bills instead of scanning every bill the org ever raised. See `ReceivablesService#outstandingBills`.

**Delinquency tiers** — `critical` (overdue ≥60 days, or late ≥6 times), `chronic` (late ≥3), `watch`. A tenant is listed only if they owe something overdue **or** have been late ≥2 times; one slip is not a pattern and a report listing everyone is a report nobody reads.

**Lateness is measured from settled bills.** `avgDaysLate` / `maxDaysLate` cover settled-late bills only — an open bill has no final lateness yet and counting its running total would flatter nobody honestly. `lateCount` does include open overdue bills.

**Reminder effectiveness uses last-touch attribution.** A payment is credited to the most recent *delivered* reminder on that bill within `REMINDER_ATTRIBUTION_DAYS` (7, matching the ladder's own cadence). Each reminder can be credited at most once. It is a signal, not proof — a tenant who always intended to pay still credits whichever text landed first.

---

## The reminder ladder (pre-existing, now surfaced)

`src/modules/bills/payment-reminders.service.ts` has been running since before the reports work: a daily 09:00 Manila cron that texts unpaid bills through `PRE_DUE → DUE → OVERDUE_1…12`, one stage each, at most one SMS per bill per day. Every attempt lands in `SmsLog` with `reminderStage`, `status`, and `origin`.

The Delinquency report is the first surface that reads that trail back. **It already contained a year of usable data before any UI existed** — worth remembering when scoping the next report: check whether the data is already being written somewhere.

Manual sends (`POST /bills/:id/remind`) record **the ladder stage the bill currently stands at**, so tonight's scheduled text for that stage is suppressed by the existing dedupe rather than double-texting. Outside the ladder's reach the stage is `MANUAL`, which matches no scheduled stage and therefore suppresses nothing. `SmsLog.origin` (`SCHEDULED` | `MANUAL`) keeps the two apart in the history and in the effectiveness stats.

---

## Traps that cost time

**RLS.** Every tenant-owned table is behind a Postgres row-level-security policy. Query through `TenantPrismaService` (`this.tenantPrisma.client`). **Raw SQL bypasses the RLS extension** — that is why aggregation is done in JS here, and it is fine: volumes are one organization's rows.

**`TenantPrismaService` is `Scope.REQUEST`.** Injecting it into a singleton that carries `@Cron` makes that provider request-scoped and **breaks the scheduler**. For request-triggered work on a cron service, pass the org id explicitly and use `withTenantContext(prisma, organizationId)` — see `bills/rent-run` and `sendManualReminder`.

**Component class names collide with DTO type names.** `ArAgingSummary` the interface and `ArAgingSummary` the component cannot coexist in one file. The pages are `ArAgingSummaryPage` / `ArAgingDetailPage`, matching the existing `TenantDetailPage`. Watch for this on any report whose type shares its page name.

**Migrations.** Never hand-write files in `prisma/migrations/`. Edit `schema.prisma`, then hand off `bun x prisma migrate dev --name <snake_case>`. Running `bun x prisma generate` first is safe and lets the code typecheck before the migration is applied.

**Angular templates are type-checked** (`strictTemplates`). A binding to a method that does not exist fails the build, not the browser — `ng build` is a real check.

**Bundle budget.** The initial bundle already exceeds its 700 kB budget (pre-existing). Report pages are lazy chunks and do not make it meaningfully worse; don't be alarmed by the warning, but don't add anything to the initial bundle either.

---

## Demo data

`lease-linq-v2-backend/prisma/seed-demo-data.ts`, run after `prisma/seed.ts` (`bun prisma/seed-demo-data.ts`). Guarded **per property**, so it extends an already-seeded org rather than skipping wholesale.

- **Brickstone Boarding House** — 8 units, 2 months of trading. Covers unit/lease states: settled, overdue, due-soon, part-paid, terminated, vacant, reserved.
- **Mabini Court Apartments** — 6 tenancies, 14 months. Built specifically for the receivables reports: covers every aging bucket and every delinquency tier, with the reminder ladder replayed over every bill that went past its due date. Bodies come from the production `buildReminderBody`, so demo texts match what the gateway would really send.

Without the court, all three receivables reports render near-empty — the boarding house alone has almost nothing overdue on most days.

---

## Not built

18 catalog entries. The blocked ones name their blocker; the rest are simply unbuilt and are mostly straightforward given the patterns above.

**Profit & Loss has its own dependency analysis** at `plan/profit-and-loss-dependencies.md` (workspace root, alongside the two project folders) — 8 blockers in build order. The load-bearing ones: no `Expense` domain exists at all; there is no way to reduce a bill, so accrual income is permanently overstated by every uncollectible; deposits are indistinguishable from rent; and the SOA template already threatens a 2% late fee that nothing computes.

Nearest-term candidates with no dependency: **Rent Roll**, **Lease Expirations**, **Vacant Units**, **Tenant Directory**, **Payment Register**, **Bill Register**, **Statements Issued** — all derivable from existing models.

---

## Verify

```bash
# backend
cd lease-linq-v2-backend && bun run test && bun run lint && bun run build

# frontend
cd lease-linq-v2 && npx ng test --watch=false && npx ng build

# design-system check on changed UI (advisory findings only)
node ~/.claude/skills/impeccable/scripts/detect.mjs --json <changed paths>
```

Known advisory: `components/report-card/report-card.ts` uses an off-ramp `11.5px` font size. Cosmetic, pre-existing, left alone deliberately.

---

## Open decisions

- Aging bands are hardcoded `1-30 / 31-60 / 61-90 / 90+`. Per-org configuration has not been asked for.
- No grace-period concept exists. Late means one day past `dueDate`.
- Delinquency thresholds (3 late = chronic, 6 or 60 days = critical) are constants in `delinquency.util.ts`, not settings.
- Favorites are per-browser localStorage. Moving them server-side changes only `report-favorites.service.ts`.
