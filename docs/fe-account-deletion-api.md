# Residence Care account deletion API

A resident can delete their Residence Care account from inside the app, as the
app stores require. Deleting removes their login only:

| Goes | Stays with the organization |
| --- | --- |
| The login (user), its password, and its membership | The resident record, with its email and phone |
| Every session, on every device, at once | Leases, ownerships, bills, payments, and payment proofs |
| The resident account that linked the login | Documents, maintenance requests, parking passes |
| Push tokens (Residence Care registers none yet) | Privacy consents and the audit log |

An active lease does not stop it, and neither does a temporary password still
to change. Nothing about the resident is erased. A deleted login cannot sign
in, and its sessions are gone, so nothing can be refreshed.

## Residence Care routes

Both need a resident session, allow a temporary password, take
`{ "password": "<current password>" }`, and allow 10 tries a minute per client.
A wrong password answers 400 `That password is incorrect.` and changes nothing.

| Method | Path | Response |
| --- | --- | --- |
| `POST` | `/portal/account/check-password` | `{ ok: true }`. Changes nothing: the app checks the password before it shows the confirm screen |
| `POST` | `/portal/account/delete` | `{ deleted: true }`. Checks the password again, then deletes. Sign out afterwards (`POST /auth/sign-out`) so the client drops its cookie; the server has already ended the session |

## Staff routes

- `GET /residents/:id` adds `appAccountDeletedAt` (ISO date or `null`): when the
  tenant deleted their app account. It is `null` while they have a login.
- `GET /residents/:residentId/portal-access` and every access action add
  `appAccountDeletedAt`. A tenant who deleted their account reads as
  `status: "INACTIVE"` with the date set.
- Re-enabling is the existing `POST /residents/:residentId/portal-access/activate`
  with `{ email }`: a fresh login with a new temporary password, the date
  cleared. That login changes the password on first sign-in and agrees to the
  privacy notice again, even a version the tenant agreed to from the old login
  (Residence Care agreements are now one per login and version).

## Audit log

- `RESIDENT_APP_ACCOUNT_DELETED` (area `tenants`, target `RESIDENT`), written in
  the deletion's transaction. The actor is the tenant's own login, as it was;
  `before.status` is how the account read (`Active`, or `Must change password`),
  `after.status` is `Deleted by tenant`. `propertyId` is the tenant's home
  property when they have one.
- Re-enabling writes the existing `RESIDENT_ACCESS_CHANGED` with
  `before.status` `Deleted by tenant` and `after.status` `Must change password`.

## Seed

The prod seed's unit 107 tenant, Rafael Domingo (`rafael.domingo@gmail.com`),
deleted his app account six days before the seed ran. His active lease, bills,
and consents are there; Settings, Users, Tenants, Add tenant login gives him a
new one.
