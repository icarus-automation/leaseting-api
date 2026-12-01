# Phase 4 API: search, filters, portal bill labels

What `leaseting-client` (Phase 5) and `leaseting-residence-care` (Phase 6)
need. Everything is additive: no field or parameter was removed or renamed.

## Auth

| Routes | Auth |
| --- | --- |
| Staff list routes below, `POST /kit/grid-query` | Staff session (bearer or cookie) with an active organization, plus the permission shown |
| `GET /portal/bills`, `GET /portal/bills/:id` | Resident Better Auth session cookie (`resident` audience only) |

## Resident portal bills (Phase 6)

`GET /portal/bills` rows and `GET /portal/bills/:id` now both carry:

```ts
chargeName: string | null; // the charge as billed, e.g. "Late fee", "Parking pass MC 3003"
label: string;             // what to show: chargeName, else the type's label ("Rent", "Parking pass")
notes: string | null;      // staff notes on the bill (detail already had it; the list is new)
```

`label` uses the same rule as staff bills. Show `label` in place of mapping
`type` on the device.

List row (`GET /portal/bills`, inside `data.data[]`):

```json
{
  "id": "3cfb9629-4dbd-4a4b-8f3d-8a17c6f9061d",
  "type": "PARKING_PASS",
  "chargeName": "Parking pass MC 3003",
  "label": "Parking pass MC 3003",
  "amount": "800",
  "paidAmount": "0",
  "balance": "800",
  "dueDate": "2026-11-24T00:00:00.000Z",
  "status": "UNPAID",
  "paidAt": null,
  "settledOn": null,
  "notes": null,
  "latestSubmission": null,
  "pendingSubmission": null
}
```

Detail (`GET /portal/bills/:id`, inside `data`). Only the three fields are new;
`lease` or `ownership`, `payments`, `submissions` and `utilityDetail` are
unchanged:

```json
{
  "id": "9e1d…",
  "type": "OTHER",
  "chargeName": "Late fee",
  "label": "Late fee",
  "amount": "500",
  "paidAmount": "0",
  "balance": "500",
  "dueDate": "2026-12-10T00:00:00.000Z",
  "status": "UNPAID",
  "paidAt": null,
  "notes": "Late fee on November rent",
  "utilityDetail": null,
  "lease": { "id": "…", "rentCharges": null, "unit": { "unitNo": "105", "property": { "id": "…", "name": "Brickstone Boarding House" } } },
  "payments": [],
  "submissions": []
}
```

## Staff list filters (Phase 5)

All are query parameters on the route's existing `GET`. **New** marks what
this phase added. Every `q` and other text search splits on spaces, ignores
case, and needs **every word** to match one of the listed fields, so
`juan santos`, `santos 301` and `bello late fee` all work. Dates are
`yyyy-mm-dd`. A reversed `…From`/`…To` pair returns `400` with
`` `paidFrom` must be on or before `paidTo`. `` (names vary by route).

| Route · permission | Parameters |
| --- | --- |
| `GET /bills` · `bills:view` | `q`: tenant name, bill label (charge name or type label) or notes (**now covers label and notes**) · **`charge`**: label only, e.g. `Late fee`; plurals match · existing: `status`, `type`, `overdue`, `dueToday`, `dueFrom`, `dueTo`, `amountMin`, `amountMax`, `hasReading`, `propertyId`, `leaseId`, `ownershipId`, `residentId`, `billId` |
| `GET /residents` · `residents:view` | `q`: first name, last name or email (**email is new**) · existing: `scope`, `propertyId`, `hasBalance`, `balanceMin`, `billType`, `overdueOnly`. Fixed: `q` with `propertyId` used to ignore `q` |
| `GET /leases` · `leases:view` | `q`: tenant name or unit number (**unit number is new**) · existing: `active`, `expiringInDays`, `endFrom`, `endTo`, `propertyId`, `unitId`, `residentId` |
| `GET /soa` · `soa:view` | **`q`**: SOA number, tenant name or unit number · **`propertyId`** · **`smsStatus`** (`NOT_SENT`, `SENT`, `FAILED`) · **`statementFrom`**, **`statementTo`** · existing: `leaseId`, `ownershipId`, `residentId` |
| `GET /audit-events` · `audit_log:view` | `q`: target name · **`actor`**: name or email of who made the change · existing: `actorId`, `area`, `action`, `propertyId`, `from`, `to` |
| `GET /maintenance-requests` (Work Orders) · `maintenance_requests:view` | **`q`**: title, notes, tenant name or unit number · **`createdFrom`**, **`createdTo`** (Manila days filed) · existing: `status`, `propertyId`, `unitId`, `residentId` |
| `GET /payment-submissions` · `payment_submissions:view` | **`q`**: tenant name, reference no., destination or account name · **`billType`** · **`paidFrom`**, **`paidTo`** · **`amountMin`**, **`amountMax`** · existing: `status`, `propertyId`, `residentId`, `billId` |

## Intelligent Search

`POST /kit/grid-query` · `kit:use`

```json
{ "grid": "bills", "text": "unpaid late fees" }
```

`grid` is one of `residents`, `bills`, `leases`, `soa`, `audit-events`,
`maintenance-requests`, `payment-submissions` (new: the last four). Each id is
its list route without the slash. Anything else returns `400`. Parking,
Properties, Reports and Settings have no grid.

Response (`data`):

```json
{
  "grid": "bills",
  "filters": { "charge": "Late fee", "status": "UNPAID" },
  "chips": [
    { "key": "charge", "label": "Charge", "value": "Late fee" },
    { "key": "status", "label": "Status", "value": "Unpaid" }
  ],
  "unresolved": [],
  "source": "keywords"
}
```

- `filters` keys are that grid's own list parameters (table above). Spread
  them into the list request as they are.
- `chips[].key` names the filter key(s) a chip sets; a date range chip is
  `"dueFrom,dueTo"`. On `soa` and `payment-submissions` two chips can share
  key `q` (tenant plus SOA no. or reference). Removing either clears `q`.
- `source`: `keywords` (parsed without AI), `model`, or `none` (nothing
  applied; show `unresolved`).

Filter keys each grid can return:

| Grid | Keys |
| --- | --- |
| `bills` | `q`, `propertyId`, **`charge`**, `type`, `status`, `overdue`, `dueToday`, `dueFrom`, `dueTo`, `amountMin`, `amountMax`, `hasReading` |
| `residents` | `q`, `propertyId`, `billType`, `overdueOnly`, `balanceMin`, `hasBalance`, `scope` |
| `leases` | `q`, `propertyId`, `expiringInDays`, `endFrom`, `endTo`, `active` |
| `soa` | `q`, `propertyId`, `smsStatus`, `statementFrom`, `statementTo` |
| `audit-events` | `area`, `actor`, `q`, `propertyId`, `from`, `to` |
| `maintenance-requests` | `q`, `propertyId`, `status` (now also `CANCELLED`), `createdFrom`, `createdTo` |
| `payment-submissions` | `q`, `propertyId`, `status`, `billType`, `paidFrom`, `paidTo`, `amountMin`, `amountMax` |

"Late fee", "late fees" and "penalty" on `bills` now return
`{ "charge": "<the org's late fee name>" }` instead of an empty result.

## Kit Entity Chips

Every Kit message object now has `entities` (staff session, `kit:use`):

- `POST /kit/conversations` → `conversation.messages[]`
- `POST /kit/conversations/:id/messages`, `POST /kit/documents/:id/refine`
- the stream `done` event of both `…/stream` routes → `conversation`,
  `message` and `messages[]`
- `GET /kit/conversations/:id` → `messages[]` (saved, so reloads match)

```ts
type KitEntity = {
  type: 'bill' | 'tenant' | 'unit' | 'property' | 'lease' | 'work_order' | 'payment_submission';
  id: string;
  label: string;
  sublabel?: string;
  status?: string;     // bill: OVERDUE | UNPAID | PAID · lease: ACTIVE | UPCOMING | EXPIRED | TERMINATED · unit: OCCUPIED | VACANT
  propertyId?: string; // set on `unit` only: a unit opens on its property page
  unitId?: string;     // reserved; not sent today
};
```

| `type` | Open |
| --- | --- |
| `bill` | `/bills/:id` |
| `tenant` | `/residents/:id` |
| `lease` | `/leases/:id` |
| `property` | `/properties/:id` |
| `unit` | `/properties/:propertyId` (focus unit `id`) |
| `work_order`, `payment_submission` | Reserved. Kit has no read for them yet, so none are sent |

- Ids come only from the records Kit read for that reply, never from the
  model's text. At most 6 per reply, deduped by `type` + `id`, most relevant
  first: tenants the question named, then each row's main record.
- Only types the asker can open are sent (`bills:view`, `residents:view`,
  `leases:view`, `properties:view` for both property and unit).
- Always an array. `[]` on user messages, replies that read no records
  (help, greetings), `/document` and export turns, and messages saved before
  this field existed. The client ships before the API, so until this API
  deploy lands the field is missing entirely: read `entities ?? []`.

Example (`"How much does Bello owe?"`, the assistant message):

```json
{
  "id": "5f0e…",
  "role": "ASSISTANT",
  "content": "Hey, Leaseting.\n\nMark Anthony Bello, Unit 105 at Brickstone Boarding House, currently owes ₱4,200.00. …",
  "sources": [],
  "entities": [
    { "type": "tenant", "id": "d25b7e9f-…", "label": "Mark Anthony Bello", "sublabel": "Unit 105" },
    { "type": "bill", "id": "8c1a…", "label": "Rent · due 17 Nov 2026", "sublabel": "₱2,200", "status": "OVERDUE" },
    { "type": "bill", "id": "41fe…", "label": "Late fee · due 1 Dec 2026", "sublabel": "₱500", "status": "UNPAID" }
  ],
  "createdAt": "2026-12-01T14:47:12.000Z",
  "document": null
}
```

## No client change needed

- Staff invite email: `ROLE_LABEL` is now the role's name (custom roles
  included), never its id, with "Team member" as the fallback.
- New organizations start without the `Other` charge item and with
  `Monthly parking` instead of `Parking`. Existing organizations keep their
  items.

## Owner billing (earlier Phase 4 contract, unchanged)

Phase 4 treats a bill as belonging to exactly one billing account: either a
lease or a unit ownership. Existing lease endpoints and response fields remain
compatible. Owner-aware clients should resolve the source from `lease ??
ownership`.

### Condo dues settings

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

### Association-dues run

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

### Source-aware bills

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

### Utility runs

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

### Statements of account

The existing lease route remains unchanged:

`POST /leases/:leaseId/soa`

The owner equivalent is:

`POST /ownerships/:ownershipId/soa`

Both accept the existing `{ billIds, sendSms? }` body. An owner SOA may contain
only unpaid bills for that ownership. SOA responses expose nullable `leaseId`
and `ownershipId`, plus nullable `lease` and `ownership` summaries. `GET /soa`
accepts either source filter. Download and SMS-resend routes work for either
source.

### Payment submissions

Resident payment-submission request bodies do not change. The server copies
`leaseId` or `ownershipId` from the selected bill, and submission list/detail
responses expose both nullable fields. Their nested bill includes nullable
`lease` and `ownership` unit/property summaries. Review, approval, cancellation,
proof, and payment behavior is otherwise unchanged.

### Resident portal

`/portal` continues to use the authenticated resident Better Auth session
cookie. It does not use the staff bearer-token API.

#### `GET /portal/me`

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

#### Owner bills and payments

The existing portal bill, dashboard, payment, destination, and
payment-submission routes also cover ownership bills. Association dues,
electricity, and water are ordinary bill types in these responses.

`GET /portal/bills/:id` keeps its existing `lease` object for lease bills. An
ownership bill instead returns an `ownership` object with `id`, `startDate`, and
`unit`; it does not return `lease`, `rentCharges`, or other rent data. Payment
destinations and QR access resolve the property through either billing source.

#### Maintenance requests

`POST /portal/maintenance-requests` also accepts a current condo owner with no
active lease. The request is filed against the residence `GET /portal/me`
reports: the active lease if there is one, otherwise the current ownership. The
request body does not change. Portal and staff maintenance-request responses
expose nullable `leaseId` and `ownershipId`; exactly one is set. A resident with
neither still receives `409`.

## Work order lifecycle

`OPEN → IN_PROGRESS → RESOLVED`, plus `CANCELLED` and a way back from
`RESOLVED` to `OPEN`. A move that does not apply answers `409` with a sentence to
show; a missing note or reason, more than three photos, or a file that is not a
JPG, PNG, or WebP answers `400`. Photos only, up to 10 MB each.

| Route | Who | Body |
| --- | --- | --- |
| `POST /maintenance-requests/:id/start` | `maintenance_requests:manage` | none |
| `POST /maintenance-requests/:id/resolve` | `maintenance_requests:manage` | JSON or multipart: `resolveNote?` (500), `photos` (0 to 3) |
| `POST /maintenance-requests/:id/cancel` | `maintenance_requests:manage`, `OPEN` or `IN_PROGRESS` | JSON: `cancelReason` (1 to 500), shown to the tenant |
| `POST /maintenance-requests/:id/reopen` | `maintenance_requests:manage`, `RESOLVED` | JSON or multipart: `reopenNote` (1 to 500), `photos` (0 to 3) |
| `POST /portal/maintenance-requests/:id/cancel` | the resident who filed it, `OPEN` | none |
| `POST /portal/maintenance-requests/:id/reopen` | the resident who filed it, `RESOLVED` | JSON or multipart: `reopenNote` (1 to 500), `photos` (0 to 3) |
| `GET …/:id/attachments/:name` | as `GET …/:id`, on both the staff and portal routes | the photo behind an attachment URL |

All of them answer with the request. List and detail responses, staff and
portal, now also carry:

```ts
status: 'OPEN' | 'IN_PROGRESS' | 'RESOLVED' | 'CANCELLED';
resolutionPhotoUrls: string[];   // completion proof of the latest resolution
reopenPhotoUrls: string[];       // photos sent with the latest reopening
cancelReason: string | null;     // null when the resident cancelled it
reopenNote: string | null;
cancelledAt: string | null;
reopenedAt: string | null;
cancelledByResident: boolean;
reopenedByResident: boolean;
timeline: {                      // oldest first, every round
  type: 'CREATED' | 'STARTED' | 'RESOLVED' | 'REOPENED' | 'CANCELLED';
  at: string;
  byResident: boolean;
  note: string | null;           // resolve note, reopen note, or cancel reason
  photoUrls: string[];
  by: { id: string; name: string } | null; // staff responses only
}[];
// staff responses only: cancelledBy, reopenedBy ({ id, name } | null)
```

Photo URLs need the caller's session, like `photoUrls`. A reopened request keeps
`startedAt`, `resolvedAt`, `resolveNote`, and `resolutionPhotoUrls` from its last
round until the next start and resolution replace them; `timeline` keeps every
round. Start, resolve, cancel, and reopen are recorded in the audit log under the
`maintenance` area.

**Rollout:** a Residence Care build from before this change rejects a `CANCELLED`
request and then cannot show the Request list. Ship the app before staff start
cancelling.
