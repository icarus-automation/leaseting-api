# Payment methods and destinations API

Payment destinations are online accounts only: a bank account, an e-wallet, or a
crypto wallet. Staff record how they received money as `CASH`, `CHECK`, or
`ONLINE`, and an online payment names the destination the money went to. Bill
payments, parking pass payments, and the onboarding move-in payment all follow
the same rules.

## Destination types

| `type` | Required account fields |
| --- | --- |
| `BANK_TRANSFER` | `accountName`, `accountNumber` |
| `E_WALLET` | `accountName`, `accountNumber` |
| `CRYPTO` | `network` (such as `TRC20`), `walletAddress` |

Every destination also has a `providerName` (GCash, Maya, BDO, USDT...). The
other pair of account fields is always `null`. QR image, instructions, enabled
state, display order, and the property/organization fallback are unchanged.

## Staff destination body

`GET /payment-destinations`, and the responses to create, update, and reorder:

```json
{
  "id": "0d6f1a2b-3c4d-4e5f-8a6b-7c8d9e0f1a2b",
  "displayName": "USDT (TRC20)",
  "type": "CRYPTO",
  "providerName": "USDT",
  "accountName": null,
  "accountNumber": null,
  "network": "TRC20",
  "walletAddress": "TQ5n8Lxk2VbP7sWm3hRfYd9cJ1aE6uZoKt",
  "instructions": "Send USDT on the TRC20 network only.",
  "isEnabled": true,
  "displayOrder": 2,
  "propertyId": null,
  "createdAt": "2026-11-21T02:00:00.000Z",
  "updatedAt": "2026-11-21T02:00:00.000Z"
}
```

The `method` field is gone from this response.

## Create and edit a destination

`POST /payment-destinations` and `PATCH /payment-destinations/:id` stay
multipart, with the QR image in `qrImage` (required on create, optional on
edit). Fields: `displayName`, `type`, `providerName`, `accountName`,
`accountNumber`, `network`, `walletAddress`, `instructions`, `propertyId`,
`displayOrder`, and on edit `isEnabled` (`"true"` or `"false"`). An empty
`propertyId` means the organization fallback, so an edit can move a destination
there (multipart has no `null`).

An edit that sends `type` or any account field is checked against the type the
destination ends up with. Fields left out keep their stored values. Switching
to `CRYPTO` clears the account pair, and switching away clears the network and
wallet. A missing required field answers `400`:

- `A bank or e-wallet destination needs an account name and account number.`
- `A crypto destination needs a network and a wallet address.`

`isEnabled: "false"` now disables the destination. Before, a multipart
`"false"` was read as `true`.

## Resident destination body (Residence Care)

`GET /portal/bills/:billId/destinations` returns the staff body plus two
compatibility rules. Residence Care builds released before destination types
validate `method`, `accountName`, and `accountNumber` as required strings:

- `method` is present and equals `type` (deprecated, read `type`).
- `accountName` and `accountNumber` are always strings. For `CRYPTO`,
  `accountName` is `"<providerName> · <network>"` (`"USDT · TRC20"`) and
  `accountNumber` is the wallet address, so the app's copy button copies the
  address.

```json
{
  "id": "0d6f1a2b-3c4d-4e5f-8a6b-7c8d9e0f1a2b",
  "displayName": "USDT (TRC20)",
  "type": "CRYPTO",
  "providerName": "USDT",
  "accountName": "USDT · TRC20",
  "accountNumber": "TQ5n8Lxk2VbP7sWm3hRfYd9cJ1aE6uZoKt",
  "network": "TRC20",
  "walletAddress": "TQ5n8Lxk2VbP7sWm3hRfYd9cJ1aE6uZoKt",
  "method": "CRYPTO",
  "instructions": "Send USDT on the TRC20 network only.",
  "isEnabled": true,
  "displayOrder": 2,
  "propertyId": null,
  "createdAt": "2026-11-21T02:00:00.000Z",
  "updatedAt": "2026-11-21T02:00:00.000Z"
}
```

A payment submission keeps the same two lines in its `accountName` and
`accountNumber`, so `GET /portal/submissions/:id` reads the same way.

## Recording a payment

`POST /bills/:billId/payments` (multipart, receipt optional):

| Field | Notes |
| --- | --- |
| `method` | `CASH`, `CHECK`, or `ONLINE` |
| `destinationId` | Required for `ONLINE`. Refused on `CASH` and `CHECK`. |
| `checkNumber`, `checkBank`, `checkDate` | Optional, `CHECK` only. `checkDate` is `yyyy-mm-dd`. |

`amount`, `paidOn`, `referenceNo`, and `notes` are unchanged.

An online payment's destination must be enabled and offered at the bill's
property: the property's own destinations, or the organization's when the
property has none. The API answers `400` with one of:

- `An online payment needs the destination the money went to.`
- `Only an online payment names a destination. Remove the destination or choose Online.`
- `Check number, bank, and date go only with a check payment.`
- `That destination is not enabled for this property. Pick one from the property's list.`

The receipt is not stored when the request is refused.

## Payment body

Every payment response (bill detail `payments`, `GET /bills/:billId/payments`,
record, void, a submission's `payment`, and the portal payment routes) adds:

```json
{
  "method": "ONLINE",
  "destinationId": "0d6f1a2b-3c4d-4e5f-8a6b-7c8d9e0f1a2b",
  "destination": {
    "id": "0d6f1a2b-3c4d-4e5f-8a6b-7c8d9e0f1a2b",
    "displayName": "BDO Savings",
    "type": "BANK_TRANSFER",
    "providerName": "BDO"
  },
  "checkNumber": null,
  "checkBank": null,
  "checkDate": null
}
```

`destination` is the destination as it is named now. It is `null` on cash and
check payments, and on online payments recorded before destinations were linked
to payments.

Approving a resident submission creates an `ONLINE` payment with the
submission's destination, even if staff disabled that destination after the
resident paid.

## Parking pass sale and renewal

`POST /parking-passes` and `POST /parking-passes/:id/renewals` take the same
`method`, `destinationId`, `checkNumber`, `checkBank`, and `checkDate`, with the
same rules and errors. `method` is optional for terminal builds that predate it:
without it, a `destinationId` means `ONLINE` and none means `CASH`.

A pass payment adds `checkNumber`, `checkBank`, and `checkDate` (a
`yyyy-mm-dd` string or `null`). `destinationName` is still copied at payment
time. A month paid through its PARKING_PASS bill takes the method and
destination of the bill payment that settled it; check details stay on that bill
payment.

## Onboarding move-in payment

The `move-in-payment` step data takes the same five fields. Saving the step
checks the destination against the property of the unit chosen in the overview.
Completing the onboarding checks it again: if the destination was disabled since,
or a draft was saved with a method that no longer exists, completion answers
`409` and ends with `Redo the move-in payment step.`

## Reports

Report rows and Kit datasets that show a payment method now show the
destination after an online method, such as `Online · BDO Savings`. The parking
pass payments report's `method` breakdown groups by `CASH`, `CHECK`, and
`ONLINE`.

## Existing data

The migration maps existing rows in place:

- Destinations: `GCASH` and `OTHER` become `E_WALLET`. `BANK_TRANSFER`, `CASH`,
  and `CHECK` become `BANK_TRANSFER`. The provider is the display name, except
  `GCash` for GCash.
- Payments: `CASH` and `CHECK` stay. Every other method becomes `ONLINE`. A
  payment approved from a submission becomes `ONLINE` with that submission's
  destination. Other old online payments have no destination.
- Pass payments: one that named a destination becomes `ONLINE`. Otherwise
  `CASH` and `CHECK` stay and the rest become `ONLINE`.
