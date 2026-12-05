# Parking pass API

Reference for the terminal and Residence Care. Paths sit under `/api/v1`. A success body is `{ statusCode, message: "Success", data }`. Dates are `YYYY-MM-DD` on the Manila calendar. Money is a two-decimal string.

A pass covers one plate at one property. It does not reserve a bay. At most one open pass exists for a property and plate match key. An ended pass stays as history and no longer blocks the plate.

## Plate match key

The match key is the plate in uppercase with spaces and dashes removed. `ABc-123` and `ABC 123` both match `ABC123`. `plateDisplay` is the typed plate, trimmed and uppercased, with spaces and dashes kept. Every lookup uses the match key.

## Validity

Validity is computed when the pass is read. It is not stored.

`today` is the Manila calendar date. `graceDays` comes from the property. A missing settings row means 0.

| `reason` | When |
| --- | --- |
| `valid` | An open pass exists and `today` is on or before `paidUntil` plus `graceDays`. |
| `lapsed` | An open pass exists and `today` is after that date. |
| `none` | No open pass exists for this property and plate match key. |

The paid-through date itself is covered. Grace days are extra days after it, and the last grace day is covered. A pass at property A is `none` at property B.

## Period

One payment covers one calendar month. The end day is the same day next month, clamped to that month's length. 31 Jan 2026 ends 28 Feb 2026. 31 Jan 2024 ends 29 Feb 2024. The end date is included.

A renewal while the pass is `valid` starts the day after `paidUntil` and ends one calendar month after `paidUntil`. Days already paid are kept. A renewal while the pass is `lapsed` starts on the payment day, which is Manila today. The amount is the property's current price for that vehicle type. A price change does not rewrite a payment already taken.

## Auth

`parking_passes:sell` and `parking_passes:administer` belong to owner and admin. A custom role may be granted either. Members do not hold them. A parking attendant's role grants no permission codes. An attendant's account can be given `parking_passes:administer` (see Attendant permissions), which lets that account link cards and nothing else. Attendants call only the routes marked for the parking audience. Those routes still check the attendant's property limits.

| Route | Who |
| --- | --- |
| `POST /parking-passes` | Parking audience, or staff with `parking_passes:sell` |
| `POST /parking-passes/:id/renewals` | Parking audience, or staff with `parking_passes:sell` |
| `GET /parking-passes/plate-check` | Parking audience, or staff with `parking:view` or `parking_passes:sell` |
| `GET /parking-passes/card-check` | Parking audience, or staff with `parking:view` or `parking_passes:sell` |
| `GET /parking-passes/sell-properties` | `parking_passes:sell` |
| `GET /parking-passes/sell-destinations` | `parking_passes:sell` |
| `GET /parking-passes` | `parking:view` |
| `GET /parking-passes/:id` | `parking:view` |
| `PATCH /parking-passes/:id/plate` | `parking_passes:administer` |
| `PUT /parking-passes/:id/card` | `parking_passes:administer`, staff or an attendant given it |
| `DELETE /parking-passes/:id/card` | `parking_passes:administer`, staff only |
| `POST /parking-passes/:id/end` | `parking_passes:administer` |
| `PATCH /parking-passes/:id/auto-renew` | `parking_passes:administer` |
| `POST /parking-passes/:id/bills` | `parking_passes:administer` |
| `POST /parking-pass-payments/:id/refunds` | `parking_passes:administer` |
| `GET /properties/:propertyId/parking-pass-prices` | `parking:view` or `parking_passes:sell` |
| `PUT /properties/:propertyId/parking-pass-prices` | `parking_rates:manage` |
| `GET /reports/parking/passes` | `reports:view_parking` |
| `GET /reports/parking/pass-payments` | `reports:view_parking` |
| `GET /reports/parking/pass-bills` | `reports:view_parking` |
| `GET /portal/parking-passes` | Residence Care resident |
| `PUT /parking-attendants/:id/permissions` | `parking_attendants:manage` and `parking_passes:administer` |

Plate change, card link and unlink, end, and refund each write one audit event in the same transaction. Sell, renew, auto-renew, and billing by hand do not.

## Prices

`GET /properties/:propertyId/parking-pass-prices`

```json
{
  "propertyId": "2b0d6a1e-7c3a-4f1e-9a11-0c5e2d8b7a01",
  "graceDays": 0,
  "prices": [{ "vehicleTypeId": "6f1c2a9e-4b7d-4c1e-9a3f-2d8b5e7c1a40", "vehicleTypeName": "Car", "amount": "1500.00" }]
}
```

`PUT /properties/:propertyId/parking-pass-prices` replaces the price list and the grace days. A vehicle type omitted from `prices` is not offered. An archived vehicle type is left out of `GET`, refused with 400 in `PUT`, and keeps its stored price through a `PUT`, so restoring the type offers it again at that price. `graceDays` is 0 to 366. Each amount is greater than 0 and has at most two decimal places.

```json
{
  "graceDays": 2,
  "prices": [{ "vehicleTypeId": "6f1c2a9e-4b7d-4c1e-9a3f-2d8b5e7c1a40", "amount": 1500 }]
}
```

The response matches the GET body. This call does not change an existing pass or payment.

## Sell lookups

The sell and renew dialogs load their pickers from these, so `parking_passes:sell` is enough: the seller needs neither `properties:view` nor `payments:view`. `GET /properties` and `GET /payment-destinations` keep their own permissions. Each returns only what a picker shows, within the caller's property limits.

`GET /parking-passes/sell-properties`: active properties, by name.

```json
[{ "id": "2b0d6a1e-7c3a-4f1e-9a11-0c5e2d8b7a01", "name": "Brickstone Residences" }]
```

`GET /parking-passes/sell-destinations`: enabled destinations at the caller's properties and the organization-wide ones (`propertyId: null`), in picker order. The account number or wallet address is masked; the full one stays behind `payments:view`. Offer a property its own destinations when it has any, otherwise the organization's, which is the rule `POST /parking-passes` checks.

```json
[
  {
    "id": "8d2f4c1a-3b5e-4f7a-9c1d-6e8b2a4f0c37",
    "displayName": "GCash Main",
    "type": "E_WALLET",
    "providerName": "GCash",
    "maskedNumber": "•••• 7907",
    "propertyId": null
  }
]
```

A crypto destination masks its wallet as the first six and last four characters, `TQ5n8L…ZoKt`.

## Sell

`POST /parking-passes`

`holderName` is required when the pass is not linked. A `leaseId` or an `ownershipId` fills the holder name and contact from that resident when those fields are omitted. Send at most one of the two ids. The lease or ownership must be at `propertyId`.

`method` is `CASH`, `CHECK`, or `ONLINE`. `ONLINE` needs a `destinationId`: an enabled destination for the property, or an organization destination when the property has none. `CHECK` takes optional `checkNumber`, `checkBank`, and `checkDate`. The payment stores the destination's display name. Leaving `method` out keeps the older behaviour: a `destinationId` means `ONLINE` and none means `CASH`. The rules and errors are in [fe-payment-methods-api.md](fe-payment-methods-api.md).

An attendant sends `shiftId` for their own open shift at this property. Staff omit `shiftId`.

A vehicle type with no price is rejected, and so is an archived vehicle type, before any payment is taken. A second open pass for the same property and plate match key is rejected. A pass already sold keeps renewing at its type's price after the type is archived.

```json
{
  "propertyId": "2b0d6a1e-7c3a-4f1e-9a11-0c5e2d8b7a01",
  "vehicleTypeId": "6f1c2a9e-4b7d-4c1e-9a3f-2d8b5e7c1a40",
  "plate": "ABC-123",
  "holderName": "Ada Santos",
  "holderContact": "09171234567"
}
```

## Pass body

`GET /parking-passes` returns an array. `propertyId` and `plate` are optional query filters. `GET /parking-passes/:id` returns one pass. Sell, renew, plate change, and end return the same pass shape.

```json
{
  "id": "8a1c0e44-1d2b-4c55-9e10-11a0b2c3d4e5",
  "plateDisplay": "ABC-123",
  "plateKey": "ABC123",
  "holderName": "Ada Santos",
  "holderContact": "09171234567",
  "propertyId": "2b0d6a1e-7c3a-4f1e-9a11-0c5e2d8b7a01",
  "propertyName": "Brickstone",
  "vehicleTypeId": "6f1c2a9e-4b7d-4c1e-9a3f-2d8b5e7c1a40",
  "vehicleTypeName": "Car",
  "leaseId": null,
  "ownershipId": null,
  "paidUntil": "2026-03-10",
  "graceDays": 0,
  "valid": true,
  "autoRenew": false,
  "endedAt": null,
  "endReason": null,
  "cardUid": "490FA779",
  "payments": [
    {
      "id": "c3d4e5f6-a7b8-4901-8c2d-3e4f5a6b7c8d",
      "amount": "1500.00",
      "periodStart": "2026-02-10",
      "periodEnd": "2026-03-10",
      "method": "CASH",
      "destinationId": null,
      "destinationName": null,
      "checkNumber": null,
      "checkBank": null,
      "checkDate": null,
      "takenById": "aa0e1f22-3b4c-4d5e-8f60-718293a4b5c6",
      "shiftId": null,
      "billId": null,
      "refundedAmount": "0.00",
      "createdAt": "2026-02-10T02:00:00.000Z",
      "refunds": []
    }
  ],
  "openBills": []
}
```

`method` is `CASH`, `CHECK`, or `ONLINE`. `valid` is false when the pass has ended or the reason would be `lapsed`. `cardUid` is the linked NFC card, or null.

`autoRenew` is always false on a pass with no lease or ownership, since such a pass never gets a bill. A payment's `billId` is set when the month was paid through the pass's bill (see Pass bills). `openBills` lists the pass's unpaid PARKING_PASS bills, oldest due first:

```json
{
  "id": "0b1c2d3e-4f50-4a61-8b72-93a4b5c6d7e8",
  "amount": "1500.00",
  "paidAmount": "0.00",
  "balance": "1500.00",
  "dueDate": "2026-03-10",
  "billingPeriod": "2026-03-11",
  "needsReview": false,
  "reviewReason": null
}
```

`reviewReason` is `pass-ended`, `month-covered`, or `auto-renew-off` on a bill that stayed open only because it has payments or a submission (see Cancelling a pass bill). `needsReview` is true whenever `reviewReason` is set.

## Renew

`POST /parking-passes/:id/renewals`

```json
{ "method": "ONLINE", "destinationId": "d1e2f3a4-b5c6-4789-8d0e-1f2a3b4c5d6e" }
```

The payment fields are the same as for a sale, and all are optional (no method and no destination is cash). An attendant includes `shiftId`. The response is the pass body with the new payment and the new `paidUntil`.

## Plate check

`GET /parking-passes/plate-check?propertyId=2b0d6a1e-7c3a-4f1e-9a11-0c5e2d8b7a01&plate=ABC%20123`

One query reads the open pass by property and plate match key.

```json
{
  "plateKey": "ABC123",
  "reason": "valid",
  "valid": true,
  "passId": "8a1c0e44-1d2b-4c55-9e10-11a0b2c3d4e5",
  "holderName": "Ada Santos",
  "paidUntil": "2026-03-10"
}
```

`reason` `none` sets `valid` to false and `passId`, `holderName`, and `paidUntil` to null. `reason` `lapsed` returns the open pass with `valid` false.

## Cards

A card is identified by its UID only: 8 uppercase hex characters with no separators. A pass has at most one card, and a card is on at most one pass in the organization.

`GET /parking-passes/card-check?propertyId=2b0d6a1e-7c3a-4f1e-9a11-0c5e2d8b7a01&cardUid=490FA779` answers like the plate check, plus `plateDisplay`. An unknown card, or a card on a pass at another property, is a 200 with `reason` `none` and nulls.

```json
{
  "cardUid": "490FA779",
  "reason": "valid",
  "valid": true,
  "passId": "8a1c0e44-1d2b-4c55-9e10-11a0b2c3d4e5",
  "plateDisplay": "ABC-123",
  "holderName": "Ada Santos",
  "paidUntil": "2026-03-10"
}
```

`PUT /parking-passes/:id/card` with `{ "cardUid": "490FA779" }` links the card, replacing any card the pass had, and returns `{ "passId", "cardUid" }`. Linking the card the pass already has is a 200. It is a 404 for an unknown pass, and a 409 for an ended pass or a card on another pass. The audit action is `PARKING_PASS_CARD_LINKED`.

`DELETE /parking-passes/:id/card` unlinks it and returns the pass body. A pass with no card is returned unchanged. The audit action is `PARKING_PASS_CARD_UNLINKED`. Ending a pass also unlinks its card.

### Attendant permissions

`PUT /parking-attendants/:id/permissions` with `{ "permissions": ["parking_passes:administer"] }` replaces the codes on one attendant's account; `[]` takes them back. `:id` is the attendant's user id. `parking_passes:administer` is the only code an attendant may hold. The response is the attendant with `grantedPermissions`, and `GET /members` returns the same field. The terminal reads `permissions` from `GET /users/me` at sign-in. The audit action is `MEMBER_PERMISSIONS_CHANGED`.

## Pass stays

`POST /parking/sessions` takes an optional `passId`. The pass must be open, valid today, at the shift's property, and on the entered plate, or the entry is a 409 and no stay is created. Every session body returns `passId`.

`GET /parking/sessions/:id/fee-preview` and `POST /parking/sessions/:id/exit` price a pass stay on the exit day. While the pass covers that day the fee is `0.00`, `billedMinutes` is 0, and `ratePlanName` is null, so the stay closes as `PAID` with no cash and needs no rate plan. Once the pass has lapsed or ended, the normal rate applies. `passId` stays on the stay either way.

## Plate change

`PATCH /parking-passes/:id/plate`

Admin only. The pass must still be open. The new match key must not belong to another open pass at the same property. The audit action is `PARKING_PASS_PLATE_CHANGED` on target `PARKING_PASS`.

```json
{ "plate": "XYZ-909" }
```

The response is the pass body.

## End

`POST /parking-passes/:id/end`

Admin only. The pass must still be open. Ending it does not refund a payment. It unlinks the pass's card and cancels the pass's unpaid bills (see Cancelling a pass bill). The audit action is `PARKING_PASS_ENDED` on target `PARKING_PASS`. Its `after` lists `cancelledBillIds` and `keptBillIds` when ending touched a bill. `reason` is 3 to 500 characters.

```json
{ "reason": "Holder sold the car" }
```

The response is the pass body with `endedAt` and `endReason` set. The link to a lease or ownership is kept.

## Pass bills

A pass linked to a lease or an ownership is billed month by month as a `PARKING_PASS` bill. Nothing runs on a schedule. These events raise, settle, or cancel bills, each in its own transaction:

- **Sell or renew.** With `autoRenew` on, the next month's bill is raised in the same transaction as the payment.
- **Paying the bill.** Any bill payment path settles it: a staff payment (`POST /bills/:billId/payments`) or an approved Residence Care submission (`POST /payment-submissions/:id/approve`). The bill counts as paid when confirmed payments cover its amount. That records a pass payment with `billId` set, moves `paidUntil`, and raises the next bill when `autoRenew` is on. A partial payment does not extend the pass.
- **Auto-renew, end, and billing by hand.** See their sections below.

A bill's terms come from the pass's `paidUntil`:

| Field | Value |
| --- | --- |
| `billingPeriod` | The day after `paidUntil`. One bill per pass and billing period, so a repeat never adds a second bill for the month. |
| `dueDate` | `paidUntil`. |
| `amount` | The property's price for the vehicle type when the bill is raised. |
| `chargeName` | `Parking pass ABC-123`. It follows a plate change while the bill is unpaid. |
| Billing source | The linked lease or ownership, with its resident, as on any other bill. |

The month a paid bill buys is worked out on the payment date, which is the latest `paidOn` among its confirmed payments. A pass still covering that day continues from `paidUntil`. A pass that lapsed starts over on the payment day, as a renewal does.

No bill is raised when the pass is unlinked or ended, when its lease is terminated or past its end date, when its ownership has been transferred, or when the vehicle type has no price. Pass bills never take a late fee and send no SMS reminder. Staff can still send a reminder by hand. A `PARKING_PASS` bill cannot be raised by hand on a lease or ownership, a charge item, or a move-in charge line. Its type cannot be changed.

A renewal covers the month a waiting bill was for. That bill is cancelled, and the following month is billed when `autoRenew` is on.

### Cancelling a pass bill

Cancelling deletes the unpaid bill, as deleting an unpaid bill by hand does. A bill with any payment (voided ones included) or any submission cannot be deleted. It stays open, and `needsReview` reads true, with the reason:

| `reviewReason` | When |
| --- | --- |
| `pass-ended` | The pass has ended. |
| `month-covered` | `paidUntil` moved past the bill's month, for example through a renewal. |
| `auto-renew-off` | `autoRenew` is off and the bill has payments or a submission. |

`DELETE /bills/:id` refuses the waiting bill of an open pass with `autoRenew` on. Turn auto-renew off instead.

### Voiding a bill payment

Voiding the payment that settled a pass bill (`POST /payments/:id/void`) reopens the bill and takes back the month it bought. The pass payment for that bill is removed, and `paidUntil` returns to the latest month still paid. The reopened bill becomes the waiting bill again, and the following month's bill is cancelled under the rules above. The void is refused with 409 once the pass has been renewed past that month.

## Auto-renew

`PATCH /parking-passes/:id/auto-renew`

Admin only. The pass must still be open.

```json
{ "autoRenew": false }
```

Turning it on bills the next month now. That is refused with 400 for an unlinked pass, an ended lease or ownership, or a vehicle type with no price. Turning it off cancels the unpaid bill (see Cancelling a pass bill). Sending `false` again when it is already off changes nothing. The response is the pass body. A linked pass is sold with `autoRenew` on.

## Bill by hand

`POST /parking-passes/:id/bills`

Admin only, with no body. It raises the next month's bill on a linked, open pass, typically one with `autoRenew` off. Repeating the call returns the same bill. The 400 cases are the same as turning auto-renew on. The response is the pass body. A bill raised by hand with `autoRenew` off can be deleted with `DELETE /bills/:id`.

## Refund

`POST /parking-pass-payments/:id/refunds`

Admin only. `amount` is greater than 0, with at most two decimal places. The sum of refunds on a payment cannot exceed that payment. `reason` is 3 to 500 characters. The audit action is `PARKING_PASS_REFUNDED` on target `PARKING_PASS_PAYMENT`.

A payment with `billId` set is refused with 409. Its money sits on the bill's payments, and refunding it would need a credit on that bill. Bills have no credit or adjustment yet. The error body carries a `code`:

```json
{
  "statusCode": 409,
  "message": "This month was paid through a bill. Bill refunds aren't supported yet.",
  "error": "Conflict",
  "code": "BILL_PAID_REFUND_UNSUPPORTED",
  "path": "/api/v1/parking-pass-payments/c3d4e5f6-a7b8-4901-8c2d-3e4f5a6b7c8d/refunds",
  "timestamp": "2026-03-12T01:00:00.000Z"
}
```

```json
{ "amount": 500, "reason": "Charged the wrong vehicle type" }
```

```json
{
  "id": "e5f6a7b8-c9d0-4123-8e4f-5a6b7c8d9e0f",
  "amount": "500.00",
  "reason": "Charged the wrong vehicle type",
  "refundedById": "aa0e1f22-3b4c-4d5e-8f60-718293a4b5c6",
  "createdAt": "2026-02-12T01:00:00.000Z"
}
```

## Shift cash

A parking shift's expected cash is the gate fees on its paid exits, plus the `CASH` pass payments taken on that shift (`shiftId`), less the refunds recorded against those payments. Declaring the shift snapshots that figure. A refund recorded after the declaration does not change it. `GET /parking/shifts/:id/summary` returns the parts beside the total:

```json
{ "expectedCash": "2120.50", "gateCash": "320.50", "passCash": "2300.00", "passRefunds": "500.00" }
```

Pass payments by GCash, bank, or through a bill never reach the drawer, so they are left out. Exit fees paid to a payment destination are left out the same way and listed apart as `nonCash`; see `docs/fe-parking-best-rate-api.md`.

## Reports

Each report takes `propertyId`. A member limited to some properties sees only those.

- `GET /reports/parking/passes?withinDays=7` lists open passes as `active`, `expiring` (cover ends within `withinDays`, default 7, at most 90), or `lapsed`. Each row has the holder, plate, vehicle type, `paidUntil`, `coveredThrough` (`paidUntil` plus grace days), `daysLeft`, `autoRenew`, and the linked `resident` (`id`, `name`, `unitNo`).
- `GET /reports/parking/pass-payments?from=&to=&terminalId=` lists pass payments and refunds made in the Manila date range, defaulting to this month. Totals, plus `breakdowns` by `day`, `month`, `property`, `method`, and `taker`. Rows carry `kind` (`payment` or `refund`, with a negative `amount`) and `source` (`terminal`, `office`, or `bill`). A terminal filter keeps the payments taken on that terminal's shifts.
- `GET /reports/parking/pass-bills` lists unpaid `PARKING_PASS` bills, most overdue first. Each row has the holder, plate, resident, `dueDate`, `daysOverdue`, `balance`, `passValid`, `passEnded`, and `needsReview` with `reviewReason`.
- `GET /reports/parking/revenue` keeps its gate-fee `totals` and `breakdowns`. It adds `lines` and `net`. `lines` holds `gate-fees` (labelled Paid exits), `pass-payments`, and `pass-refunds` (negative) for the same window. `net` is their sum.

## Residence Care

A resident sees the passes linked to their own lease or ownership, and pays a pass bill like any other bill. These portal changes only add to what the portal already returns.

`GET /portal/parking-passes` lists those passes, open ones first, then ended ones, latest `paidUntil` first. Each pass carries its unpaid bills.

```json
[
  {
    "id": "8a1c0e44-1d2b-4c55-9e10-11a0b2c3d4e5",
    "plateDisplay": "ABC-123",
    "holderName": "Ada Santos",
    "vehicleTypeName": "Car",
    "propertyName": "Brickstone",
    "paidUntil": "2026-03-10",
    "graceDays": 2,
    "valid": true,
    "autoRenew": true,
    "endedAt": null,
    "openBills": [
      { "id": "0b1c2d3e-4f50-4a61-8b72-93a4b5c6d7e8", "amount": "1500.00", "balance": "1500.00", "dueDate": "2026-03-10" }
    ]
  }
]
```

An open bill's `id` is a portal bill. `GET /portal/bills` and `GET /portal/bills/:id` return it with `type` `PARKING_PASS`, and their fields are unchanged. The resident pays it through `GET /portal/bills/:billId/destinations` and `POST /portal/submissions`, as for rent. Once staff approve the submission, the pass extends, and the next month's bill appears in `openBills` while `autoRenew` is on. `autoRenew` is false once a pass has ended. Residents cannot change auto-renew.
