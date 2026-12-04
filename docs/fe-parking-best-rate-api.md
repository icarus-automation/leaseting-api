# Parking: best rate, non-cash exits and shift verification

What changed for the gate, the web client and reports. Paths are under `/api/v1`. The terminal's own view of these routes is in `leaseting-parking-terminal/docs/api-needs.md`.

## Best rate at exit

`GET /parking/sessions/:id/fee-preview` and `POST /parking/sessions/:id/exit` price the stay with the fee engine under every live (non-archived) rate plan that has an amount for the stay's vehicle type, and charge the lowest. A plan the engine cannot price for that stay is left out. There are no built-in hourly, daily, weekly or monthly rules: every plan, custom ones included, is priced the same way.

The preview adds:

| Field | Notes |
| --- | --- |
| `ratePlanId` | The plan `feeAmount` is priced on. Null on a covered pass stay. |
| `bestRate` | `{ ratePlanId, ratePlanName, feeAmount }`, the cheapest plan. Null on a covered pass stay. |
| `quotes` | Every live plan that prices the stay, cheapest first. Empty on a covered pass stay. |
| `ratePlanOverridden` | `true` when `?ratePlanId=` asked for a plan that costs more than the best rate. |

`ratePlanId` on the preview query or the exit body picks another plan from `quotes`. Omitted, the exit charges the best rate at the moment of collection. A plan dearer than the best rate is recorded as switched: the session's `ratePlanOverridden` is `true`, and the audit log gets `PARKING_RATE_OVERRIDDEN` on the session, with the best plan and fee in `before` and the charged ones in `after`. A plan that ties the best rate is not a switch.

The organization's default transient plan still cannot be archived or deleted, which keeps one live plan for the gate to price with. It no longer decides the fee.

## Non-cash exits

`GET /parking/shifts/:id/payment-destinations` lists the enabled payment destinations an attendant can take an exit fee through (`id`, `displayName`, `type`, `providerName`). The caller's own open shift only; 409 once it is declared.

`POST /parking/sessions/:id/exit` takes, besides `shiftId` and `amountTendered`:

| Field | Notes |
| --- | --- |
| `method` | `CASH` (the default when omitted) or `ONLINE`. |
| `destinationId` | `ONLINE` only, required. An enabled destination. |
| `referenceLast4` | `ONLINE` only, required. Exactly 4 letters or digits from the end of the payer's reference; stored in capitals. |
| `reference` | `ONLINE` only, optional, up to 64 characters. Must end in `referenceLast4`, ignoring spaces and dashes. |

A cash exit takes none of the three. For `ONLINE`, `amountTendered` must equal the fee priced at that moment, and change is `0.00`; a fee of `0.00` is refused ("Record the exit as cash"). There is no proof photo and no gateway.

Every session body (terminal and `GET /parking-overview/sessions`) adds `ratePlanOverridden`, `paymentMethod`, `paymentDestinationId`, `paymentDestinationName`, `paymentReferenceLast4` and `paymentReference`. Sessions paid before this change read as `CASH` with no destination.

## Shift cash: drawer and non-cash apart

A shift's expected cash is the drawer only: `CASH` gate fees and `CASH` pass payments, less their refunds. `ONLINE` exits never count towards it. `GET /parking/shifts/:id/summary` and `GET /parking-overview/shifts` add `nonCashTotal` and `nonCash`, one line per destination, highest first: `{ destinationId, destinationName, exits, amount }`.

## Supervisor verification

`POST /parking-overview/shifts/:id/verify` replaces `POST /parking-overview/shifts/:id/confirm`, which is gone (404).

```json
{ "receivedCash": 800, "note": "Counted twice with the attendant" }
```

- `receivedCash` is the cash the supervisor counted, 0 or more, 2 decimals at most.
- `note` is optional, up to 2000 characters, whatever the variance.

Only a `DECLARED` shift can be verified. An open shift answers 409 ("This shift is still open…"), and a verified one answers 409 ("This shift was already verified. A verified shift is final."). Verifying sets the status to `CONFIRMED` and records who verified it and when. `expectedCash` and `declaredCash` never change. The audit action is `PARKING_SHIFT_VERIFIED` on the shift, with expected, declared, received, the variance and the note in `after`.

The shift response adds `receivedCash`, `receivedVariance` (received less declared: declared 850, received 800 reads `-50.00`) and `verifyNote`. The existing `variance` (declared less expected) is unchanged. Shifts confirmed before this change have `receivedCash` null.

The route needs the `parking_shifts:verify` permission, listed in the Phase 1 permission catalog and grantable to any role. Owner and admin hold it. Migration `20261204100037_parking_shift_verify_permission` gives it to every custom role that held the old `parking:confirm_shift`, so nobody who could confirm loses access.

## Reports

- `GET /reports/parking/revenue`: `totals` adds `nonCashCollected` (the part of `collected` taken `ONLINE`) and `overridden` (exits charged above the best rate); every breakdown row adds `overridden`.
- `GET /reports/parking/shift-cash`: each row adds `receivedCash`, `receivedVariance`, `verifyNote` and `nonCashCollected`.

## Deploy order

The exit body's new fields, the verify route and the destinations route are new to the API. Deploy the API first, then merge the client and install the terminal build. A client older than the API has no Confirm button (the route it called is gone), so shifts wait for verification until the new client ships.
