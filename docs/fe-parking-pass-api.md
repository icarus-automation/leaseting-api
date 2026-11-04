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

`parking_passes:sell` and `parking_passes:administer` belong to owner and admin. A custom role may be granted either. Members do not hold them. A parking attendant holds no permission codes and calls only the routes marked for the parking audience. Those routes still check the attendant's property limits.

| Route | Who |
| --- | --- |
| `POST /parking-passes` | Parking audience, or staff with `parking_passes:sell` |
| `POST /parking-passes/:id/renewals` | Parking audience, or staff with `parking_passes:sell` |
| `GET /parking-passes/plate-check` | Parking audience, or staff with `parking:view` or `parking_passes:sell` |
| `GET /parking-passes` | `parking:view` |
| `GET /parking-passes/:id` | `parking:view` |
| `PATCH /parking-passes/:id/plate` | `parking_passes:administer` |
| `POST /parking-passes/:id/end` | `parking_passes:administer` |
| `POST /parking-pass-payments/:id/refunds` | `parking_passes:administer` |
| `GET /properties/:propertyId/parking-pass-prices` | `parking:view` |
| `PUT /properties/:propertyId/parking-pass-prices` | `parking_setup:manage` |

Plate change, end, and refund each write one audit event in the same transaction. Sell and renew do not.

## Prices

`GET /properties/:propertyId/parking-pass-prices`

```json
{
  "propertyId": "2b0d6a1e-7c3a-4f1e-9a11-0c5e2d8b7a01",
  "graceDays": 0,
  "prices": [{ "vehicleTypeId": "6f1c2a9e-4b7d-4c1e-9a3f-2d8b5e7c1a40", "vehicleTypeName": "Car", "amount": "1500.00" }]
}
```

`PUT /properties/:propertyId/parking-pass-prices` replaces the price list and the grace days. A vehicle type omitted from `prices` is not offered. `graceDays` is 0 to 366. Each amount is greater than 0 and has at most two decimal places.

```json
{
  "graceDays": 2,
  "prices": [{ "vehicleTypeId": "6f1c2a9e-4b7d-4c1e-9a3f-2d8b5e7c1a40", "amount": 1500 }]
}
```

The response matches the GET body. This call does not change an existing pass or payment.

## Sell

`POST /parking-passes`

`holderName` is required when the pass is not linked. A `leaseId` or an `ownershipId` fills the holder name and contact from that resident when those fields are omitted. Send at most one of the two ids. The lease or ownership must be at `propertyId`.

`destinationId` is optional. Omit it to record cash. When set, it must be an enabled destination for the property, or an organization destination when the property has none. The payment stores that destination's method and display name.

An attendant sends `shiftId` for their own open shift at this property. Staff omit `shiftId`.

A vehicle type with no price is rejected. A second open pass for the same property and plate match key is rejected.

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
  "endedAt": null,
  "endReason": null,
  "payments": [
    {
      "id": "c3d4e5f6-a7b8-4901-8c2d-3e4f5a6b7c8d",
      "amount": "1500.00",
      "periodStart": "2026-02-10",
      "periodEnd": "2026-03-10",
      "method": "CASH",
      "destinationId": null,
      "destinationName": null,
      "takenById": "aa0e1f22-3b4c-4d5e-8f60-718293a4b5c6",
      "shiftId": null,
      "refundedAmount": "0.00",
      "createdAt": "2026-02-10T02:00:00.000Z",
      "refunds": []
    }
  ]
}
```

`method` is `CASH`, `BANK_TRANSFER`, `GCASH`, `CHECK`, or `OTHER`. `valid` is false when the pass has ended or the reason would be `lapsed`.

## Renew

`POST /parking-passes/:id/renewals`

```json
{ "destinationId": "d1e2f3a4-b5c6-4789-8d0e-1f2a3b4c5d6e" }
```

Both fields are optional. Cash omits `destinationId`. An attendant includes `shiftId`. The response is the pass body with the new payment and the new `paidUntil`.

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

## Plate change

`PATCH /parking-passes/:id/plate`

Admin only. The pass must still be open. The new match key must not belong to another open pass at the same property. The audit action is `PARKING_PASS_PLATE_CHANGED` on target `PARKING_PASS`.

```json
{ "plate": "XYZ-909" }
```

The response is the pass body.

## End

`POST /parking-passes/:id/end`

Admin only. The pass must still be open. Ending it does not refund a payment. The audit action is `PARKING_PASS_ENDED` on target `PARKING_PASS`. `reason` is 3 to 500 characters.

```json
{ "reason": "Holder sold the car" }
```

The response is the pass body with `endedAt` and `endReason` set. The link to a lease or ownership is kept.

## Refund

`POST /parking-pass-payments/:id/refunds`

Admin only. `amount` is greater than 0, with at most two decimal places. The sum of refunds on a payment cannot exceed that payment. `reason` is 3 to 500 characters. The audit action is `PARKING_PASS_REFUNDED` on target `PARKING_PASS_PAYMENT`.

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
