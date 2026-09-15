# Late fees

Staff configure one org-wide late-fee rule. When it is on, unpaid rent past grace is posted as a separate bill, once per rent bill. GET never creates a row. A missing row is off.

## Sub-features

- `late-fee-rule-get-default` returns off, grace 5, null fee and charge item, without inserting.
- `late-fee-rule-patch-on` upserts an enabled rule with grace, Post as, and a fixed or percent fee.
- `late-fee-rule-patch-off` turns posting off and keeps the last configured values.
- `late-fee-rule-refuse-rent` rejects Post as a RENT charge item.
- `late-fee-run` posts eligible overdue rent for the session org and is a no-op on a second call.

## How to get to it (user POV)

- Settings → Late fees: `GET /api/v1/late-fee-rule` and `PATCH /api/v1/late-fee-rule`.
- Nightly poster at 02:45 Asia/Manila, boot catch-up, or `POST /api/v1/bills/late-fee-run`.

## Driving it with verify.mjs

Preconditions:

- Doctor reports the instance is worth driving.
- Staff session exists (`sign-in --as staff`) with an active organization.
- `GET /api/v1/charge-items --as staff` includes an unarchived non-RENT item (seeded name `Late fee`). If it is missing, create `verify-late-fee-<run>` with `billType=OTHER` first.
- Prefer a `verify-` unpaid rent bill that is already past the grace you will save. Do not enable late fees against the shared seed portfolio unless you immediately PATCH `{ "mode": "OFF" }` afterward.

- **Default GET.** Open Settings → Late fees. Run `bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs request GET /api/v1/late-fee-rule --as staff --out .cursor/skills/verify-leaseting-api/evidence/late-fees/get-before.json`. HTTP 200. Unwrapped `mode` is `OFF`. `graceDays` is 5 when the org has never saved. Repeat the GET (`get-before-2.json`). Still `OFF`, and no new row is implied (same body).
- **Refuse Rent.** PATCH on with a RENT charge item. Write `{ "mode": "ON", "graceDays": 0, "chargeItemId": "<rent-item-id>", "fee": { "kind": "FIXED", "amount": 100 } }` to a temp JSON file. Run `… request PATCH /api/v1/late-fee-rule --as staff --body-file <that-file> --expect-status 400 --out …/refuse-rent.json`. Message mentions Rent and skip the month.
- **Enable fixed.** PATCH on with the non-RENT item and a positive fixed amount using `--body-file` (`patch-on.json`). HTTP 200. `mode` is `ON`. `fee.kind` is `FIXED`. `chargeItem.id` matches.
- **Read-back.** GET again (`get-on.json`). Same `mode`, `fee`, and `chargeItem`.
- **Run.** Trigger posting. Run `… request POST /api/v1/bills/late-fee-run --as staff --out …/run-1.json`. HTTP 200. Body has `posted` and `skipped` numbers. If a past-grace unpaid rent bill exists with no late fee yet, `posted` is at least 1. List bills (`bills-after.json`) and confirm a row with `sourceRentBillId` set (or `chargeName` matching Post as) for that rent.
- **Idempotent run.** POST the run again (`run-2.json`). `posted` is 0 for the same rent. No second fee.
- **Toggle off.** PATCH `{ "mode": "OFF" }` (`patch-off.json`). GET (`get-off.json`) is `mode` `OFF` and still shows the last fee and charge item. POST late-fee-run (`run-off.json`) has `posted` 0.
- **Proof.** Keep `get-before.json`, `patch-on.json`, `run-1.json`, `run-2.json`, and `patch-off.json`.

## Gotchas

- `--json` cannot send the nested `fee` object. Use `--body-file` for ON payloads. Flattened `--json fee=...` will 400.
- Enabled without `chargeItemId` or with amount 0 is 400. That is the write contract, not a server bug.
- `POST /bills/late-fee-run` posts for the session org only. Super admin without an active org gets 403.
- Enabling with grace 0 charges every unpaid rent due yesterday or earlier. Turn the rule off after the verify run on a shared database.
- Do not expect a Billing tools menu item. The verify trigger is the HTTP run, not the bills UI.
- Seed does not insert a `late_fee_rules` row. Off with no row is the default.
