# Phase 4 owner-billing API

Phase 4 treats a bill as belonging to exactly one billing account: either a
lease or a unit ownership. Existing lease endpoints and response fields remain
compatible. Owner-aware clients should resolve the source from `lease ??
ownership`.

## Condo dues settings

Property create, update, list, and detail responses expose:

```ts
duesPricingBasis: 'FIXED' | 'PER_SQM';
duesAmount: number | null;
duesRatePerSqm: number | null;
duesDueDay: number; // 1..31; short months use their final day
```

Send the fields through the existing multipart property create/update routes.
For `FIXED`, configure `duesAmount`; for `PER_SQM`, configure
`duesRatePerSqm`. A per-sqm dues run multiplies that rate by each unit's
`floorAreaSqm`. Existing properties migrate with a fixed basis, day 1, and no
amount; the run skips them until an applicable amount is configured.

The existing `billsElectricityByDefault` and `billsWaterByDefault` fields also
apply to new condo ownerships. Each ownership keeps its copied flags afterward.

## Association-dues run

`POST /bills/dues-run` requires `bills:manage` and returns:

```json
{ "created": 3, "skipped": 1 }
```

It bills current ownerships in accessible condo properties, up to seven days
before the due date. Each bill has type `ASSOCIATION_DUES`, an `ownershipId`,
and no `leaseId`. The database and service make the run idempotent per
ownership, type, and billing month. No dues bill is created with a due date
before that ownership's start date. A resale therefore leaves the seller's old
bills intact while future periods begin on the buyer's ownership.

The same run also executes on application boot and nightly at 02:35 Manila
time, matching the existing rent-run lifecycle.

`GET /bills/dues-run/preview` and `GET /bills/rent-run/preview` also require
`bills:manage`. They create nothing and return how many bills the matching run
would create now, for the caller's properties, using the run's own selection
and skips:

```json
{ "count": 3 }
```

## Source-aware bills

Bill list/detail responses now use one of these mutually exclusive sources:

```ts
{
  leaseId: string;
  ownershipId?: undefined;
  lease: BillSourceSummary;
}

// or

{
  leaseId: null;
  ownershipId: string;
  lease: null;
  ownership: BillSourceSummary;
}
```

`BillSourceSummary` contains `id`, `resident`, and `unit` (including the
property). `GET /bills` accepts an `ownershipId` filter in addition to the
existing `leaseId` filter. `POST /ownerships/:ownershipId/bills` is the owner
equivalent of the existing manual lease-bill route.

Payments, voids, overdue summaries, reminders, late fees, calendar bill events,
and receivables use the bill's source and work for both account kinds.
Calendar bill entries expose nullable `leaseId` and `ownershipId`; receivables
rows do the same.

## Utility runs

`GET /bills/utility-run/preview` includes active leases and current ownerships
whose copied flag enables the selected utility. Each preview row contains
exactly one identifier:

```ts
{ leaseId: string; ownershipId?: never; /* readings and resident/unit fields */ }
// or
{ ownershipId: string; leaseId?: never; /* readings and resident/unit fields */ }
```

Send that same identity on each `POST /bills/utility-run` row. Owner utility
bills use the property's association-dues day as their due day. Last readings
and monthly idempotency are scoped to the specific lease or ownership.

`taxBasis` (`'WHOLE_CHARGE' | 'ADMIN_FEE'`, default `'WHOLE_CHARGE'`) sets what
both `vatRate` and `whtRate` are charged on: usage plus admin fee, or the admin
fee alone. A single bill from a meter reading takes the same `taxBasis` inside
its `utilityDetail`. Each bill stores its breakdown in `utilityDetail` when it
is created (`subtotal`, `adminFee`, `vat`, `wht`, `taxBasis`, plus the rates),
and `amount` is the total. Staff `GET /bills/:id`
and resident `GET /portal/bills/:id` return the same `utilityDetail`. A later
run never rewrites it. SOA utility lines carry the same lines as
`breakdown: { label, amount }[]`, withholding negative.

## Statements of account

The existing lease route remains unchanged:

`POST /leases/:leaseId/soa`

The owner equivalent is:

`POST /ownerships/:ownershipId/soa`

Both accept the existing `{ billIds, sendSms? }` body. An owner SOA may contain
only unpaid bills for that ownership. SOA responses expose nullable `leaseId`
and `ownershipId`, plus nullable `lease` and `ownership` summaries. `GET /soa`
accepts either source filter. Download and SMS-resend routes work for either
source.

## Payment submissions

Resident payment-submission request bodies do not change. The server copies
`leaseId` or `ownershipId` from the selected bill, and submission list/detail
responses expose both nullable fields. Their nested bill includes nullable
`lease` and `ownership` unit/property summaries. Review, approval, cancellation,
proof, and payment behavior is otherwise unchanged.

## Resident portal

`/portal` continues to use the authenticated resident Better Auth session
cookie. It does not use the staff bearer-token API.

### `GET /portal/me`

Tenant responses are unchanged: `residence` contains `leaseId`, property, and
unit fields.

For a current condo owner with no active lease, `residence` instead contains:

```json
{
  "ownershipId": "uuid",
  "startDate": "2026-01-15T00:00:00.000Z",
  "propertyId": "uuid",
  "propertyName": "Mariposa Residences",
  "unitId": "uuid",
  "unitNo": "301"
}
```

The owner form intentionally has no `leaseId`, rent, due-day, or lease-term
fields. `residence` is `null` when the resident has neither an active lease nor
a current ownership.

### Owner bills and payments

The existing portal bill, dashboard, payment, destination, and
payment-submission routes also cover ownership bills. Association dues,
electricity, and water are ordinary bill types in these responses.

`GET /portal/bills/:id` keeps its existing `lease` object for lease bills. An
ownership bill instead returns an `ownership` object with `id`, `startDate`, and
`unit`; it does not return `lease`, `rentCharges`, or other rent data. Payment
destinations and QR access resolve the property through either billing source.

### Maintenance requests

`POST /portal/maintenance-requests` also accepts a current condo owner with no
active lease. The request is filed against the residence `GET /portal/me`
reports: the active lease if there is one, otherwise the current ownership. The
request body does not change. Portal and staff maintenance-request responses
expose nullable `leaseId` and `ownershipId`; exactly one is set. A resident with
neither still receives `409`.
