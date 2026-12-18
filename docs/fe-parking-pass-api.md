# Parking pass API: Residence Care

What Residence Care still needs to show a resident their parking passes. The staff client and the terminal already use the rest of the pass API. Paths sit under `/api/v1`. A success body is `{ statusCode, message: "Success", data }`. Dates are `YYYY-MM-DD` on the Manila calendar. Money is a two-decimal string.

## What a pass is

A pass covers one plate at one property, a calendar month at a time. It does not reserve a bay. Staff sell, renew, and end passes. A resident only sees them and pays their bills.

A pass linked to the resident's lease or ownership is billed month by month as a `PARKING_PASS` bill.

## Validity

- `paidUntil` is the last paid day, and it is covered.
- `graceDays` are extra covered days after it. The last grace day is covered.
- `valid` is false once the pass has ended (`endedAt` set) or Manila today is after `paidUntil` plus `graceDays`.

## `GET /portal/parking-passes`

Residence Care resident session. Lists the passes linked to the resident's own lease or ownership: open passes first, latest `paidUntil` first, then ended passes, most recently ended first.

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

`openBills` lists the pass's unpaid bills for this resident, oldest due first. `autoRenew` is false once a pass has ended. Residents cannot change auto-renew.

## Paying a pass bill

An open bill's `id` is a portal bill. `GET /portal/bills` and `GET /portal/bills/:id` return it with `type` `PARKING_PASS` and a `label` such as `Parking pass ABC-123`. The resident pays it through `GET /portal/bills/:billId/destinations` and `POST /portal/submissions`, as for rent.

Once staff approve the submission and the bill is paid in full, the pass extends by one calendar month. A pass that still covered the payment date continues from `paidUntil`. A lapsed pass with one unpaid bill starts over on the payment date. A partial payment does not extend the pass. While `autoRenew` is on, the next month's bill then appears in `openBills`, due on the new `paidUntil`.

While `autoRenew` is on, each month gets its own bill when it is due, even if earlier ones are unpaid, so `openBills` can hold several. Paying one of several pays for that bill's own month. Cancelled bills are never returned.
