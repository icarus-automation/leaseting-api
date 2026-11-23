# Charge items: frequency, system items, and one-time charges

Every line in onboarding lease terms is added into the lease's monthly rent bill, so a
charge item says how often it is billed.

## Charge item body

`GET /charge-items`, and the responses to create, update, archive, and restore, add
`frequency` (`MONTHLY` or `ONE_TIME`), `isSystem`, and `systemKey`:

- `LATE_FEE`: late fees always post as it.
- `SECURITY_DEPOSIT`: the onboarding deposit step bills the security deposit as it.

Leaseting creates both system items. Leave them out of every charge picker.

Defaults: Monthly Rent, Parking, Association Dues, Storage, Internet, and Other are
`MONTHLY`. Key Deposit is `ONE_TIME`. Late fee and Security Deposit are the `ONE_TIME`
system items.

## Create and edit

`POST /charge-items` and `PATCH /charge-items/:id` take an optional `frequency`
(default `MONTHLY`). Editing, archiving, or restoring a system item, or giving any item
a system item's name in any letter case, answers `409`.

## Lease terms

The `lease-terms` step refuses a one-time or system item with `400`, linked or typed by
name. Completing checks again (`409`, ending `Redo lease terms.`).

## One-time charges at move-in

The `deposit` step takes optional `oneTimeCharges` (up to 20):
`{ chargeItemId, name, billType, description?, amount }`. Each needs a live, non-system
`ONE_TIME` item. The saved line takes the item's name and bill type. Anything else
answers `400`.

The `move-in-payment` step takes `oneTimeAmounts`: what was received for each one-time
charge, in the same order. An amount above its charge answers `400`. If the charges
changed after the payment was entered, completing answers `409` (`Redo the move-in
payment step.`).

Completing posts one bill per one-time charge, due on the lease start date, with
`chargeName` set to the item name and notes set to the description, plus a payment for
what was received. The security deposit bill carries `chargeName` "Security Deposit".

## Bills raised by hand

Creating a bill takes an optional `chargeItemId`. The bill takes the item's name as
`chargeName` and its bill type, which overrides `type`. A system or archived item
answers `400`. An edit cannot change it.

## Bill names elsewhere

The bills on `GET /leases/:id`, `GET /residents/:id` (lease and ownership bills), and a
unit's outstanding bills now include `chargeName`. Show it in place of the type label
when it is set, as the bills list already does with `label`.

## Late fee rule

`PATCH /late-fee-rule` no longer needs `chargeItemId`. It is accepted and ignored. The
rule always posts as the Late fee system item.

## Existing data

The migration only adds the columns. Reset the database (or reseed) so the defaults
above apply.
