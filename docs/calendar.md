# Operations calendar API

The calendar is a read-only projection of existing operational records. It has no event table, migration, write endpoint, recurrence generator, or background job. Changes to source records appear on the next feed request.

## Endpoints

Both endpoints use the normal `/api/v1` prefix and response envelope. They require a signed-in staff member (`owner`, `admin`, or `member`) and an active organization. Queries use `TenantPrismaService` and explicit organization predicates; the caller cannot select an organization through query parameters.

| Endpoint | Parameters | Response data |
| --- | --- | --- |
| `GET /calendar/events` | Required `start`, `end`; optional `propertyId` | `{ events, today, timeZone: "Asia/Manila" }` |
| `GET /calendar/properties` | None | `{ id, name, isArchived }[]`, sorted by name and ID |

`start` and `end` must be real `YYYY-MM-DD` dates, with a range of 1–93 days. Start is inclusive and end is exclusive: September is `start=2026-09-01&end=2026-10-01`. Timestamps, invalid dates, unknown parameters, and malformed UUIDs return 400. A valid property UUID outside the current organization returns no entries.

The property picker includes archived properties because their lease and financial history remains meaningful. Active onboarding entries exclude archived units and properties.

## Projection rules

| Type | Source day | Stable ID | Rule |
| --- | --- | --- | --- |
| `LEASE_START` | `Lease.startDate` | `lease-start:<leaseId>` | Skip a start cancelled by termination before it began. |
| `LEASE_END` | `Lease.endDate` or earlier termination day | `lease-end:<leaseId>` | Early termination replaces the scheduled end; it does not add another event. |
| `BILL_DUE` | `Bill.dueDate` | `bill-due:<billId>` | Include issued bills, including paid bills and bills for ended leases. |
| `MOVE_IN` | Saved onboarding overview start date | `move-in:<onboardingId>` | Only in-progress walks without a linked lease and with a valid date and active unit/property. |

Onboarding falls back to the legacy `lease-terms.data.startDate` field when overview has no start date. Undated drafts are omitted; a dated draft may appear before the tenant is selected. Completed/cancelled walks disappear. Completing a walk produces lease and bill records through the existing onboarding flow; the calendar then projects those records without duplicating the planned move-in.

Each event includes `id`, `type`, `title`, `date`, `status`, `statusLabel`, `sourceId`, `leaseId`, `property`, `unit`, nullable `tenant`, and nullable `amount`/`balance`. Amounts are decimal strings with two places, in PHP. Entries are sorted by date and stable ID. See `src/modules/calendar/calendar.types.ts` for the complete contract.

Date columns retain their literal day. Termination timestamps are converted to their Manila day. Status is evaluated on the current Manila day returned as `today`, even when browsing a past period: the feed is not an accounting snapshot as of that period.

- Bills: confirmed payments exclude voided rows. Balance is face amount minus confirmed payments, clamped at zero. Legacy `PAID` bills remain settled even without payment rows. Status precedence is paid, overdue, due today, part paid, then unpaid/upcoming.
- Lease starts: started, starts today, or upcoming. Natural ends: ended, ends today, ends soon within 30 days, or upcoming. Early termination is explicitly labelled.
- Planned move-ins: past planned date, planned today, or in progress. A past planned date means the walk remains incomplete; it does not assert whether physical move-in occurred.

## Bounds and source links

The database limits each source query to the requested dates and property. Each has a 5,000-row guard; an overflow returns a useful 400 asking for a property or a shorter range, rather than returning a silently truncated calendar. Lease rows may produce two milestones.

Search, entry-type selection and the outstanding-bills filter run on the bounded feed in the frontend. This keeps type counts consistent and avoids refetching for each toggle.

Calendar bill links use the additive `GET /bills?billId=<uuid>` filter. Both list rows and pagination count use the exact ID, inside the normal tenant-scoped query. Other links use the existing lease and onboarding detail routes.

## Extension and verification

Work orders remain a future source. Add them when the domain records a real scheduled/due date: add a discriminated event type, a bounded tenant-scoped query, stable source identity, source navigation and appropriate status labels. Do not map creation timestamps to implied deadlines. Any future forecast of unissued rent needs a separately labelled projection contract.

Verified on 2026-09-05:

- Backend production build passed.
- `npm test -- --runInBand calendar staff-endpoint-roles bills.service`: 35 tests passed, covering projection, validation, boundaries, balances, source filters and authorization declarations.
- A read-only local PostgreSQL smoke check returned six September entries for one organization and verified unique IDs, date bounds, property narrowing and an absent-property result. No fixtures were inserted.
- The running API exposes both new routes and returns 401 without authentication.

No database migration is required. Deploy/restart the backend alongside the frontend so `/calendar/events` and `/calendar/properties` are available.
