# Email and payment API

Reference for the staff app and Residence Care. Paths sit under `/api/v1`. Errors use the usual envelope (`statusCode`, `message`, `error`, `path`, `timestamp`). A 409 or 422 adds the fields named below.

Password length for a new password is 8 to 128 characters, the same rule as accepting a staff invitation.

## Set a password

`POST /set-password`. No session.

Request body:

- `token` (string). The `token` query on the link in the email.
- `password` (string).

Success is `{ "ok": true }`.

`404` when the token is malformed, unknown, or does not match the current link. `410` when that link has expired. Sending a new invite replaces the link, so the previous token becomes `404`.

```json
{ "ok": true }
```

## Resend an invite

`POST /members/:memberId/resend-invite`. Session required.

A resident target needs `residents:manage_access`. Any other role needs `members:invite`. The service checks the permission that matches the target, so holding only one of them is enough to call the route and not enough for the other kind of person.

`409` when the member is not invited (`This person is not waiting on an invite.`).

Success is `{ "ok": true }`. The email is `tenant-invite` for a resident and `staff-invite` for anyone else. A staff member already has a membership, so `ACCEPT_URL` is `/set-password?token=`, not the accept-invite page.

## Send a password reset

`POST /members/:memberId/password-reset`. Session required. The route allows `members:update`. The service then allows only an owner or an admin.

- A member, or any other role, gets `403`.
- Resetting yourself gets `403`.
- An admin resetting an owner or another admin gets `403`.
- An owner can reset an admin, a member, a custom role, a resident, an attendant, or another owner.
- An invited person gets `409` with `This person has not set a password yet. Resend their invite.`
- A deactivated person gets `409`.

Success is `{ "ok": true }`. The message is the same email as forgot-password.

## Forgot password

`POST /auth/request-password-reset`. No session. This is Better Auth.

Request body: `{ "email": "ada@example.com" }`.

Success is `{ "status": true, "message": "If this email exists in our system, check your email for the reset link" }` whether or not the address exists. The link is `{STAFF_APP_URL}/reset-password?token=` and expires in one hour. The person sets the new password with Better Auth `POST /auth/reset-password`.

## Organization contact email

`GET /organization` needs `organization:view`. `PATCH /organization` needs `organization:update`.

`contactEmail` is a string or `null` on the GET body, next to `addressLine` and `city`. On PATCH, send `contactEmail` to change it. An empty string stores `null`.

```json
{
  "id": "0b6a7f3e-9d3c-4c1e-8f57-2b8f1d0c9a11",
  "name": "Brickstone Realty",
  "addressLine": "624 Quezon Ave.",
  "city": "Quezon City",
  "contactEmail": "office@brickstone.test",
  "logo": null
}
```

## Residence Care access

`POST /residents/:residentId/portal-access/activate` needs `residents:manage_access`.

Request body: `{ "email": "ada@example.com" }`.

The response has no temporary password.

```json
{
  "residentId": "a1a5a111-1111-4111-8111-111111111111",
  "status": "INVITED",
  "email": "ada@example.com",
  "appAccountDeletedAt": null
}
```

`status` is `INACTIVE`, `INVITED`, `ACTIVE`, or `DISABLED`.

`POST /residents/:residentId/portal-access/reset` needs `residents:manage_access`, then the same owner and admin rules as password reset. An active tenant receives the reset email and the response is the access object above with `status` `ACTIVE`. An invited tenant gets `409` telling you to resend the invite. The response never includes a password.

Finishing onboarding emails the same tenant invite when the tenant has no login yet. Saving the tenant step, and finishing onboarding, both return `422` when that tenant has no email. Creating a tenant outside onboarding still allows a missing email.

## Record a payment

`POST /bills/:billId/payments` needs `payments:record`. Multipart form, same fields as before, plus optional `confirmPendingProof`.

Send `confirmPendingProof` as the string `true` to record a payment while a Residence Care proof for that bill is still awaiting review. Without it, a pending proof returns `409`:

```json
{
  "statusCode": 409,
  "message": "A Residence Care proof for this bill is still awaiting review. Confirm to record this payment anyway.",
  "error": "ConflictException",
  "pendingProof": {
    "id": "c3c5c111-1111-4111-8111-111111111111",
    "amount": "1500.00",
    "paidOn": "2026-12-01"
  },
  "path": "/api/v1/bills/bill-id/payments",
  "timestamp": "2026-12-07T07:00:00.000Z"
}
```

`amount` is a decimal string. `paidOn` is `YYYY-MM-DD`. When several proofs are pending, `pendingProof` is the oldest.

`paidOn` after today in Asia/Manila is `422`.

Send header `Idempotency-Key` (at most 200 characters). The same key on the same bill returns the original payment and does not send another receipt. The same key on a different bill is `409`.

The payment response includes `acknowledgementNo`, for example `AR-2026-000123`.

## Edit a bill amount

`PATCH /bills/:id` needs `bills:manage`.

An amount below the sum of confirmed payments is `409`. The message includes that paid total, for example `Amount cannot be below the 60.00 already paid on this bill.`

An amount equal to what has been paid marks the bill paid. Raising the amount of a paid bill reopens it when the new amount is still at least the paid total. Any other edit of a paid bill stays `409`.

## Void a payment

`POST /payments/:id/void` needs `payments:void`.

Request body: `{ "reason": "Recorded on the wrong bill" }`. A blank reason is `422`. A voided payment that has an acknowledgement number emails the tenant. The number stays on the payment.
