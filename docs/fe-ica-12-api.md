# Per-sqm rent

Staff can price a unit as a fixed asking rent, or as floor area times a rate per square meter. A new lease stores the signed pesos and, for a per-square-meter unit, the area and rate used that day. Later edits to the unit do not change that lease or bills already generated from it.

Every route below requires a staff session. Organization roles are `owner`, `admin`, and `member`. Send `Authorization: Bearer <token>` or the session cookie.

Successful JSON is wrapped.

```json
{ "statusCode": 200, "message": "Success", "data": {} }
```

Read `data`. New pricing fields in `data` are JSON numbers. `monthlyRent` stays a decimal string.

`45.5` square meters at `650` per square meter is `29575` pesos.

## Property default rate

`POST /api/v1/properties` and `PATCH /api/v1/properties/:id` accept `defaultRatePerSqm`. Omit it on create to store null. On update, omit it to leave the column, or send `null` to clear it. The value is at least `0` and has at most 2 decimal places.

List, detail, create, update, and archive responses add the field.

```json
{ "defaultRatePerSqm": 200 }
```

Clearing the default does not rewrite units. A per-square-meter unit with no override then reads `computedMonthlyRent: null`.

## Unit pricing

`POST /api/v1/floors/:floorId/units` and `PATCH /api/v1/units/:id` accept these fields.

| Field | Create | Update |
| --- | --- | --- |
| `pricingBasis` | optional `FIXED` or `PER_SQM`. Omitted means `FIXED`. | optional. Cannot be null. |
| `floorAreaSqm` | optional number greater than `0`, at most 2 decimal places. | same, or `null` to clear. |
| `ratePerSqmOverride` | optional number at least `0`, at most 2 decimal places. | same, or `null` to clear. |

`monthlyRent` is still the fixed asking rent. Lease create does not read it.

`GET /api/v1/units`, `GET /api/v1/units/:id`, `GET /api/v1/floors/:id`, and the create, update, and archive responses add five fields.

| Field | Meaning |
| --- | --- |
| `pricingBasis` | `FIXED` or `PER_SQM` |
| `floorAreaSqm` | number or null |
| `ratePerSqmOverride` | number or null. `0` is a rate. `null` uses the property default. |
| `effectiveRatePerSqm` | override when set, otherwise the property default. Null when neither is set. |
| `computedMonthlyRent` | whole pesos for `PER_SQM` when area and rate are both present. Null for `FIXED`. Null for `PER_SQM` when area or rate is missing. |

Unit detail `activeLease` adds `rentPricingBasis`, `rentFloorAreaSqm`, and `rentRatePerSqm` beside `monthlyRent`.

Example create body for the 45.5 by 650 case, with the property default already `650`.

```json
{
  "unitNo": "108",
  "monthlyRent": 5000,
  "pricingBasis": "PER_SQM",
  "floorAreaSqm": 45.5
}
```

Example `data` for that unit.

```json
{
  "unitNo": "108",
  "monthlyRent": "5000",
  "pricingBasis": "PER_SQM",
  "floorAreaSqm": 45.5,
  "ratePerSqmOverride": null,
  "effectiveRatePerSqm": 650,
  "computedMonthlyRent": 29575
}
```

An override replaces the default. `30` square meters with override `150` and default `200` reads `computedMonthlyRent` `4500`.

Saving `PER_SQM` without what it needs is `400`.

| Missing | Message |
| --- | --- |
| Area only | `A per-sqm unit needs a floor area.` |
| Rate only | `A per-sqm unit needs a rate per sqm. Set the unit override or the property default.` |
| Both | `A per-sqm unit needs a floor area. A per-sqm unit needs a rate per sqm. Set the unit override or the property default.` |

A zero area is the missing-area case. A negative override is `400` with `Rate per sqm cannot be negative.`

## Direct leases

`POST /api/v1/leases` still requires `monthlyRent`.

For a `FIXED` unit the server stores that amount, including centavos, and writes a null breakdown. For a `PER_SQM` unit the server stores the whole-peso product and ignores the body amount. `10.25` square meters at `10` per square meter is `102.5`, which stores as `103`.

Clients cannot send the breakdown fields. The response returns them.

```json
{
  "unitId": "3f1c0a7e-2b8d-4c5a-9e11-0a1b2c3d4e5f",
  "tenantId": "8a2b6c1d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
  "startDate": "2026-11-01",
  "endDate": "2027-11-01",
  "monthlyRent": 1,
  "dueDay": 5
}
```

Example `data` when the unit is 45.5 square meters at 650.

```json
{
  "monthlyRent": "29575",
  "rentPricingBasis": "PER_SQM",
  "rentFloorAreaSqm": 45.5,
  "rentRatePerSqm": 650
}
```

A fixed lease looks like this.

```json
{
  "monthlyRent": "4800.5",
  "rentPricingBasis": "FIXED",
  "rentFloorAreaSqm": null,
  "rentRatePerSqm": null
}
```

List, detail, update, and terminate return the same three fields. `GET /api/v1/tenants/:id` returns them on each lease.

An incomplete per-square-meter unit is the same `400` as a unit save. A missing unit is `404` `Unit not found`.

`PATCH /api/v1/leases/:id` can still change dates, `dueDay`, and `notes`. It can change `monthlyRent` only when `rentPricingBasis` is `FIXED`. The same field on a `PER_SQM` lease is `400`.

```json
{ "monthlyRent": 100 }
```

```text
Per-sqm rent is fixed at signing. Create a new lease to change it.
```

Clients cannot send the snapshot columns on update.

Changing the unit area or rate after the lease exists leaves that lease's `monthlyRent`, snapshot columns, and existing bill amounts unchanged.

## Bill detail

`GET /api/v1/bills` keeps the lease embed as id, tenant, and unit. `GET /api/v1/bills/:id` adds `monthlyRent` and the three snapshot fields on `lease`. `monthlyRent` is the decimal string. The bill `amount` is the amount stored on the bill.

```json
{
  "amount": "5000",
  "lease": {
    "monthlyRent": "5000",
    "rentPricingBasis": "PER_SQM",
    "rentFloorAreaSqm": 25,
    "rentRatePerSqm": 200
  }
}
```

When the contract is rent only, staff can render `45.5 sqm × 650 = 29575` from `rentFloorAreaSqm`, `rentRatePerSqm`, and `monthlyRent`.

## Onboarding

`PATCH /api/v1/onboardings/:id/steps/lease-terms` still takes `dueDay` and `charges`. For a `PER_SQM` unit the server requires exactly one charge with `billType` `RENT`. It replaces that line's `amount` with the whole-peso product and leaves every other line. The saved step is what completion bills. `monthlyRent` on the finished lease is the sum of the priced lines.

```json
{
  "data": {
    "dueDay": 5,
    "charges": [
      { "name": "Monthly Rent", "billType": "RENT", "amount": 1 },
      { "name": "Parking", "billType": "OTHER", "description": "Slot B2", "amount": 1500 }
    ]
  }
}
```

For 25 square meters at a default of 200, the stored rent line amount is `5000` and the contract total is `6500`.

Zero rent lines, or two, is `400` `A per-sqm unit has one rent charge.` A missing unit on this step is `404` `Unit not found`. No unit chosen yet is `409` `Choose a unit before lease terms.` A non-positive total is still `400` `The rent charges must add up to more than zero`.

`POST /api/v1/onboardings/:id/complete` prices the unit again. If a line amount changed, the response is `409` and nothing is written.

```text
Per-sqm rent changed after lease terms. Redo lease terms and the move-in payment.
```

If the unit was removed, completion is still `409` `The chosen unit no longer exists. Redo the overview step.`
