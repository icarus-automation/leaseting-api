# Staff access (leaseting-client)

Contract for gating the staff web app by permission instead of by role name, and for managing the team: a `permissions` array on `GET /api/v1/users/me`, `GET /api/v1/access/catalog` for labels and groups, [custom roles](#roles), the [team](#team-members) and [invitation](#invitations) routes, [Google sign-in](#google-sign-in), and the [audit log](#audit-log).

The five system roles are `owner`, `admin`, `member`, `tenant` and `parking_attendant`. They are locked: nobody edits or deletes them, and `tenant` and `parking_attendant` stay locked to their apps. Owners and admins can add custom roles, each a named set of catalog codes. There are no property limits yet.

A role id is a system role's name (`member`) or a custom role's UUID. `Member.role`, `organizationRole` on `/users/me`, and every `:roleId` hold the same values, so a role id from one route works in the others.

## Permission codes

A code is `area:action`, e.g. `payments:void`. Every staff route on the API requires one or more codes, checked in the session's active organization. Treat codes as opaque strings, and ignore a code you do not know: the server is the authority and may add codes later.

## `GET /api/v1/users/me`

Any signed-in session (staff, Residence Care, parking terminal). Unchanged except for `permissions` and `organizationRoleName`.

```ts
type Me = {
  id: string
  name: string
  displayName: string
  email: string
  image?: string | null
  role?: string | null // platform role on the user, 'admin' = super admin
  organizationRole: string | null // a role id: system name or custom role UUID
  organizationRoleName: string | null // new: 'Member', or the custom role's name
  audience: 'staff' | 'tenant' | 'parking'
  permissions: string[] // new
  features: { sms: boolean }
}
```

`permissions` lists the codes the caller holds in the active organization, in catalog order. For a custom role these are exactly the role's codes. It is `[]` for tenant and parking attendant accounts, for a staff account with no active organization, and for the platform super admin.

Show `organizationRoleName`, not `organizationRole`: for a custom role the id is a UUID.

Example `data` for a member (abridged; a member holds 24 codes, owners and admins hold all 37):

```json
{
  "id": "5c1d…",
  "name": "Ana Cruz",
  "displayName": "Ana Cruz",
  "email": "ana@example.com",
  "image": null,
  "role": "user",
  "organizationRole": "member",
  "audience": "staff",
  "permissions": ["properties:view", "properties:manage", "bills:view", "bills:manage", "payments:view"],
  "features": { "sms": true }
}
```

Replace `organizationRole === 'member'` checks with code checks. The codes a member lacks:

| Code | Was |
| --- | --- |
| `payments:record`, `payments:void` | owner or admin |
| `payment_submissions:review` | owner or admin |
| `payment_destinations:manage` | owner or admin |
| `tenants:manage_access` | owner or admin |
| `parking:void`, `parking:confirm_shift` | owner or admin |
| `parking_attendants:manage` | owner or admin |
| `organization:update` | owner or admin |
| `members:invite`, `members:update`, `members:deactivate` | owner or admin ([team routes](#team-members)) |
| `roles:manage` | owner or admin ([role routes](#roles)) |

```ts
const can = (me: Me, code: string) => me.permissions.includes(code)

saveButton.hidden = !can(me, 'organization:update')
```

Hiding a control is a convenience. The API still checks every call.

## `GET /api/v1/access/catalog`

Staff session holding `roles:view` (owner, admin and member all do). `401` without a session; `403` for Residence Care and parking sessions. The body only changes with a deploy, so fetch it once per session.

```ts
type AccessCatalog = {
  groups: {
    id: string
    label: string
    permissions: {
      code: string // show under the label
      label: string
      description: string
      scopable: boolean
      grantable: boolean // new: a custom role may hold it
    }[]
  }[]
  roles: {
    id: 'owner' | 'admin' | 'member' | 'tenant' | 'parking_attendant'
    label: string
    description: string
    audience: 'staff' | 'tenant' | 'parking'
    permissions: string[]
  }[]
}
```

- `groups` come in display order, and each code appears in exactly one group. Show `label` with `code` underneath.
- `scopable: true` marks a property-bound permission that a later phase will narrow to a person's assigned properties. Nothing is narrowed yet.
- `grantable: false` marks a code no custom role may hold: `members:invite`, `members:update`, `members:deactivate` and `roles:manage`. Team and role management stays with owners and admins. On the role editor, show these codes disabled, e.g. "Owner and admin only".
- `roles` are the system roles only; custom roles come from [`GET /api/v1/roles`](#get-apiv1roles). Show a role whose `audience` is not `staff` as locked: it can never be given to staff.

Example `data` (abridged to one group and two roles):

```json
{
  "groups": [
    {
      "id": "payments",
      "label": "Payments",
      "permissions": [
        { "code": "payments:view", "label": "View payments", "description": "See payments, proof of payment, and the accounts tenants pay into.", "scopable": true, "grantable": true },
        { "code": "payments:void", "label": "Void payments", "description": "Reverse a confirmed payment. The payment and the reason stay in its history.", "scopable": true, "grantable": true }
      ]
    }
  ],
  "roles": [
    { "id": "admin", "label": "Admin", "description": "Every permission.", "audience": "staff", "permissions": ["properties:view", "…"] },
    { "id": "parking_attendant", "label": "Parking attendant", "description": "Parking terminal app only. Cannot be given to staff.", "audience": "parking", "permissions": [] }
  ]
}
```

The groups, in order: Properties, Tenants and leases, Billing, Payments, Maintenance, Parking, Reports and Kit, Organization, Team and roles.

## Roles

The Roles page: the five system roles and the organization's custom roles. Every route acts on the session's active organization; a custom role id from another organization answers `404`. Success bodies come in the usual `{ statusCode, message, data }` envelope; the examples show `data`.

```ts
type Role = {
  id: string // 'owner' | 'admin' | 'member' | 'tenant' | 'parking_attendant', or a custom role's UUID
  name: string // system roles: their label, e.g. 'Parking attendant'
  description: string | null
  kind: 'system' | 'custom'
  isLocked: boolean // true for every system role: no edit, no toggle, no delete
  isActive: boolean // always true for system roles
  isAssignable: boolean // PATCH /members/:memberId/role accepts it right now
  audience: 'staff' | 'tenant' | 'parking' // custom roles are always 'staff'
  permissions: string[] // catalog codes, in catalog order
  memberCount: number // everyone here who holds it, deactivated people included
  createdAt: string | null // ISO timestamp; null for system roles
  updatedAt: string | null
}
```

The locked-role flags:

| Role | `kind` | `isLocked` | `isAssignable` | Label |
| --- | --- | --- | --- | --- |
| `owner` | `system` | `true` | `false` (ownership moves by [transfer](#post-apiv1membersmemberidtransfer-ownership)) | System · Locked |
| `admin`, `member` | `system` | `true` | `true` | System · Locked |
| `tenant`, `parking_attendant` | `system` | `true` | `false` (app-only, never staff) | System · Locked |
| A custom role | `custom` | `false` | same as `isActive` | Custom, with an Active switch |

Hide Edit, the Active switch, and Delete when `isLocked` is true. Duplicate works on every staff role, system or custom.

The rules, enforced on every route below whatever the client shows:

- A custom role holds catalog codes only. Codes the catalog marks `grantable: false` are refused, even from the owner.
- No granting beyond what you hold: you can only create, edit, duplicate, switch or delete a role whose codes you hold yourself. Owners and admins hold every code, and `roles:manage` can't be given to a custom role, so today only owners and admins manage roles and this never refuses them.
- Names are unique in the organization, ignoring case and extra spaces, and can't be a system role's id or label (`Admin`, `parking attendant`).
- One role per person. A custom role is given through [the role change](#patch-apiv1membersmemberidrole).
- Permission changes reach the role's holders on their next request. Refetch `/users/me` after editing a role you hold.

An inactive custom role can't be newly given to anyone: the role change answers `409`. Members who already hold it keep it, and keep every permission it grants, including later edits. It stays listed, editable and duplicable, and can be deleted once nobody holds it. Turning it back on makes it assignable again.

### `GET /api/v1/roles`

`roles:view` (owner, admin, member). Query, all optional:

| Param | Values |
| --- | --- |
| `kind` | `system`, `custom` |
| `isActive` | `true`, `false`. System roles are always active, so `false` lists inactive custom roles only |

Not paginated. `data` is `Role[]`: system roles first (`owner`, `admin`, `member`, `tenant`, `parking_attendant`), then custom roles by name.

```json
[
  { "id": "owner", "name": "Owner", "description": "Every permission. Owns the organization.", "kind": "system", "isLocked": true, "isActive": true, "isAssignable": false, "audience": "staff", "permissions": ["properties:view", "…"], "memberCount": 1, "createdAt": null, "updatedAt": null },
  { "id": "parking_attendant", "name": "Parking attendant", "description": "Parking terminal app only. Cannot be given to staff.", "kind": "system", "isLocked": true, "isActive": true, "isAssignable": false, "audience": "parking", "permissions": [], "memberCount": 2, "createdAt": null, "updatedAt": null },
  { "id": "6f1c2a9e-4b7d-4c1e-9a3f-2d8b5e7c1a40", "name": "Leasing agent", "description": "Front desk", "kind": "custom", "isLocked": false, "isActive": true, "isAssignable": true, "audience": "staff", "permissions": ["tenants:view", "leases:view", "leases:manage"], "memberCount": 3, "createdAt": "2026-10-30T02:15:00.000Z", "updatedAt": "2026-10-30T02:15:00.000Z" }
]
```

### `GET /api/v1/roles/:roleId`

`roles:view`. One `Role`, system or custom. `404` for an unknown custom role id.

### `POST /api/v1/roles`

`roles:manage` (owner, admin). Body:

```json
{ "name": "Leasing agent", "description": "Front desk", "permissions": ["tenants:view", "leases:view", "leases:manage"] }
```

| Field | Rules |
| --- | --- |
| `name` | 2 to 50 characters, trimmed, inner spaces collapsed |
| `description` | Optional, up to 200 characters. `null` or `""` for none |
| `permissions` | Catalog codes, at most one of each. `[]` is allowed: the role grants nothing yet |

`201` with the new `Role`: active, `memberCount: 0`, and a new UUID `id` that never changes, even when the role is renamed.

### `PATCH /api/v1/roles/:roleId`

`roles:manage`. Body: any of `name`, `description` and `permissions`, with the same rules; at least one. `permissions` replaces the whole set. `description: null` clears it. Returns the `Role`. A request that changes nothing writes nothing and returns the role as it is. The Active switch has [its own route](#patch-apiv1rolesroleidactive).

### `POST /api/v1/roles/:roleId/duplicate`

`roles:manage`. `:roleId` is any staff role: `owner`, `admin`, `member` or a custom role. Body, all optional:

```json
{ "name": "Senior leasing agent", "description": "Front desk lead" }
```

`201` with the copy: a new, active custom role with the source's codes. Without `name` it is called `Leasing agent (copy)`, then `Leasing agent (copy 2)` and on. Without `description` it keeps a custom source's description; a copy of a system role starts with none. A copy of `owner` or `admin` leaves out the `grantable: false` codes.

### `PATCH /api/v1/roles/:roleId/active`

`roles:manage`. Body:

```json
{ "isActive": false }
```

Returns the `Role`. `409` when it is already in that state, so send the opposite of the role's current `isActive`.

### `DELETE /api/v1/roles/:roleId`

`roles:manage`. No body. Returns the deleted `Role` as it was. Refused while anyone holds the role, deactivated people included:

```json
{
  "statusCode": 409,
  "message": "3 people have this role. Give them another role before deleting it.",
  "error": "Conflict",
  "code": "ROLE_IN_USE",
  "details": { "memberCount": 3 },
  "path": "/api/v1/roles/6f1c2a9e-4b7d-4c1e-9a3f-2d8b5e7c1a40",
  "timestamp": "2026-10-30T02:20:11.000Z"
}
```

To find the holders, call [`GET /api/v1/members?role=<roleId>`](#get-apiv1members).

### Role errors

Refusals from the role routes carry a `code` to switch on, and sometimes `details`. Show `message` to people.

| Status | `code` | `details` | When | Message |
| --- | --- | --- | --- | --- |
| `400` | `UNKNOWN_PERMISSION` | `{ permissions }`: the unknown codes | A code is not in the catalog | `Some of these permissions do not exist. Reload the permission list and try again.` |
| `400` | `PERMISSION_NOT_GRANTABLE` | `{ permissions }`: the refused codes | A code is marked `grantable: false` | `Some of these permissions can't be given to a custom role. They stay with owners and admins.` |
| `400` | `ROLE_UPDATE_EMPTY` | | `PATCH` with none of the fields | `Send a name, a description, or permissions to change.` |
| `400` | `ROLE_NOT_COPYABLE` | | Duplicating `tenant` or `parking_attendant` | `Tenant and parking attendant roles belong to their own apps, so they can't be copied.` |
| `403` | `ROLE_LOCKED` | | Editing, switching or deleting a system role | `System roles are locked. Duplicate one to make a custom role you can change.` |
| `403` | `PERMISSION_NOT_HELD` | `{ permissions }`: the codes you lack | Giving codes you lack | `You can't give a role permissions you don't have yourself.` |
| `403` | `PERMISSION_NOT_HELD` | `{ permissions }`: the codes you lack | Changing a role that holds codes you lack | `You can't change a role that has permissions you don't have yourself.` |
| `404` | `ROLE_NOT_FOUND` | | Unknown custom role id, or another organization's | `Role not found` |
| `409` | `ROLE_NAME_TAKEN` | | Another role here has the name | `Another role in this organization already has this name.` |
| `409` | `ROLE_NAME_TAKEN` | | A system role's id or label | `That name belongs to a system role. Choose another.` |
| `409` | `ROLE_NAME_TAKEN` | | Duplicate without `name`, every automatic name taken | `Every automatic name for this copy is taken. Choose a name for it.` |
| `409` | `ROLE_IN_USE` | `{ memberCount }` | Deleting a role someone holds | `3 people have this role. Give them another role before deleting it.` |
| `409` | `ROLE_ALREADY_ACTIVE`, `ROLE_ALREADY_INACTIVE` | | Switching to the current state | `This role is already active.` / `This role is already inactive.` |

A `:roleId` that is neither a system role nor a UUID answers `400` with `roleId must be a system role or a custom role id`. Body validation failures answer `400` with the usual array of messages and no `code`.

## Team members

Every route acts on the session's active organization; ids from another organization answer `404`. Success bodies come in the usual `{ statusCode, message, data }` envelope; the examples show `data`.

```ts
type Member = {
  id: string // membership id: the one these routes take
  userId: string
  name: string
  email: string
  image: string | null
  role: string // a role id: 'owner' | 'admin' | 'member' | 'tenant' | 'parking_attendant', or a custom role's UUID
  roleName: string | null // new: 'Admin', or the custom role's name; null only if the role no longer exists
  audience: 'staff' | 'tenant' | 'parking' // custom role holders are 'staff'
  // Staff: deactivated in this organization. Tenants and parking attendants:
  // their Residence Care or terminal login is turned off on their own page.
  status: 'ACTIVE' | 'DEACTIVATED'
  deactivatedAt: string | null // ISO timestamp
  joinedAt: string
}

type Page<T> = { data: T[]; meta: { total: number; page: number; limit: number; lastPage: number } }
```

The rules, enforced on every route below whatever the client shows:

- One role per person. `owner` is only ever given by [transfer](#post-apiv1membersmemberidtransfer-ownership).
- Nobody changes their own role or deactivates themselves.
- Admins act on members and custom role holders only. Changing, deactivating or reactivating an admin or owner takes the owner.
- Nobody gives a role above their own: one that outranks theirs, or a custom role with a code they don't hold.
- The organization always keeps an active owner.
- Tenants and parking attendants are listed but not managed here: their access stays on the tenant and parking attendant pages.

### `GET /api/v1/members`

`members:view` (owner, admin, member). Query, all optional:

| Param | Values |
| --- | --- |
| `q` | Matches name or email, case-insensitive |
| `role` | A role id: `owner`, `admin`, `member`, `tenant`, `parking_attendant`, or a custom role's UUID |
| `status` | `ACTIVE`, `DEACTIVATED` |
| `audience` | `staff` (custom role holders included), `tenants`, `attendants` |
| `page`, `limit` | Default `1` and `10`; `limit` at most `50` |

Sorted by name. `data` is a `Page<Member>`:

```json
{
  "data": [
    { "id": "8f0c…", "userId": "5c1d…", "name": "Ana Cruz", "email": "ana@example.com", "image": null, "role": "admin", "roleName": "Admin", "audience": "staff", "status": "ACTIVE", "deactivatedAt": null, "joinedAt": "2026-10-30T02:15:00.000Z" },
    { "id": "2d4e…", "userId": "9a7b…", "name": "Ben Santos", "email": "ben@example.com", "image": null, "role": "6f1c2a9e-4b7d-4c1e-9a3f-2d8b5e7c1a40", "roleName": "Leasing agent", "audience": "staff", "status": "ACTIVE", "deactivatedAt": null, "joinedAt": "2026-10-30T03:40:00.000Z" }
  ],
  "meta": { "total": 2, "page": 1, "limit": 10, "lastPage": 1 }
}
```

### `PATCH /api/v1/members/:memberId/role`

`members:update` (owner, admin). Body:

```json
{ "role": "6f1c2a9e-4b7d-4c1e-9a3f-2d8b5e7c1a40" }
```

`role` is `admin`, `member`, or the id of an active custom role (`isAssignable: true` in [`GET /api/v1/roles`](#get-apiv1roles)). It replaces the person's one role. Returns the updated `Member`. Refusals:

| Status | Message |
| --- | --- |
| `404` | `Role not found` (`code: "ROLE_NOT_FOUND"`): unknown custom role id, or another organization's |
| `409` | `This role is inactive. Turn it back on before giving it to anyone.` |
| `409` | `This person already has that role.` |
| `403` | `You can't give someone a role above your own.` |

### `POST /api/v1/members/:memberId/deactivate`

`members:deactivate` (owner, admin). No body. Returns the `Member` with `status: "DEACTIVATED"`.

Access ends in this organization only. The membership row stays, and every session the person has is signed out, so their next request answers `401`. Signing in again works and lands in any other organization they belong to; this one refuses them everywhere: staff routes answer `403`, `/users/me` lists no permissions, and `POST /api/v1/auth/organization/set-active` into it answers `403` with `Your access to this organization has been turned off. Ask its owner or an admin to turn it back on.`

### `POST /api/v1/members/:memberId/reactivate`

`members:deactivate` (owner, admin). No body. Returns the `Member` with `status: "ACTIVE"`. `409` when they are not deactivated.

### `POST /api/v1/members/:memberId/transfer-ownership`

`members:update`, and the caller must be the owner (`403` for an admin). `:memberId` is the new owner: an active staff member. The caller becomes an admin. No body.

```json
{
  "previousOwner": { "id": "1a2b…", "role": "admin", "…": "…" },
  "newOwner": { "id": "8f0c…", "role": "owner", "…": "…" }
}
```

Refetch `/users/me` afterwards: the caller's permissions change with the role.

## Invitations

Invitations add staff only, as `admin` or `member`, and expire after 7 days. One open invitation per email: resend or revoke it rather than inviting again. To give a newcomer a custom role, invite them as `member` and [change their role](#patch-apiv1membersmemberidrole) once they join.

```ts
type Invitation = {
  id: string
  email: string
  role: 'admin' | 'member'
  status: 'PENDING' | 'EXPIRED' | 'ACCEPTED' | 'REVOKED' | 'DECLINED' // EXPIRED: pending, past expiresAt
  expiresAt: string
  createdAt: string
  invitedBy: { id: string; name: string } | null
}
```

The email links to `<staff app>/accept-invite?token=…`, so the client serves an `/accept-invite` page that reads `token` from the query string. The token is the invitee's credential: never log it or send it anywhere but the two public routes below. Resending issues a new token and retires the old link.

### `GET /api/v1/invitations`

`members:view` (owner, admin, member). Open invitations, newest first, expired ones included so they can be resent. `data` is `Invitation[]`.

### `POST /api/v1/invitations`

`members:invite` (owner, admin). Body:

```json
{ "email": "ben@example.com", "role": "member" }
```

`201` with the `Invitation`. The email goes out before the call returns; if it cannot be sent the call answers `503` and nothing is saved. Refusals:

| Status | Message |
| --- | --- |
| `409` | `This email belongs to a Residence Care or parking terminal account, so it can't be used for a staff login. Invite them with a different email.` |
| `409` | `This email belongs to a tenant in this organization, so it can't be used for a staff login. Invite them with a different email.` |
| `409` | `This person is already on the team.` / `This person is already on the team but deactivated. Reactivate them instead.` |
| `409` | `This email already has a pending invitation. Resend it instead.` / `This email has an expired invitation. Resend it, or revoke it before inviting again.` |
| `403` | `You can't give someone a role above your own.` |

Staff of another Leaseting organization can be invited on their usual email.

### `POST /api/v1/invitations/:invitationId/resend`

`members:invite` (owner, admin). No body. Sends the email again with a fresh 7-day expiry, expired invitations included. Returns the `Invitation`. `410` once revoked, `409` once accepted.

### `POST /api/v1/invitations/:invitationId/revoke`

`members:invite` (owner, admin). No body. Returns the `Invitation` with `status: "REVOKED"`; its link stops working.

### `POST /api/v1/invitations/preview`

Public, for the accept page. Body:

```json
{ "token": "0b6a7f3e-….Q2x…" }
```

```json
{ "email": "ben@example.com", "role": "member", "organizationName": "Brickstone Realty", "expiresAt": "2026-11-06T09:00:00.000Z", "hasAccount": false }
```

`hasAccount: false` means ask for a name and a new password; `true` means the email already signs in to Leaseting (for another organization), so ask for that password instead.

### `POST /api/v1/invitations/accept`

Public. Body:

```json
{ "token": "0b6a7f3e-….Q2x…", "name": "Ben Santos", "password": "a-long-password" }
```

`name` (2 to 80 characters) is required when `hasAccount` is false and ignored otherwise. `password` is 8 to 128 characters: the new account's password, or the existing account's current one. `201`:

```json
{ "organizationId": "7d3e…", "organizationName": "Brickstone Realty", "email": "ben@example.com", "role": "member", "isNewAccount": true }
```

The call does not sign anyone in. Follow it with `POST /api/v1/auth/sign-in/email`, or start [Google sign-in](#google-sign-in) with the same token. Google sign-in signs the person in.

Errors for both public routes:

| Status | Message |
| --- | --- |
| `404` | `This invitation link is not valid. It may have been replaced by a newer invitation email.` |
| `410` | `This invitation has expired. Ask the person who invited you to send it again.` |
| `410` | `This invitation was revoked. Ask the person who invited you for a new one.` |
| `409` | `This invitation was already accepted. Sign in instead.` |
| `401` | `That password does not match the Leaseting account for this email.` (accept only) |
| `400` | `Enter your name to create your account.` (accept only) |

## Google sign-in

Staff can sign in with Google. A tenant or parking attendant cannot. An email that is not already staff, and has no pending invitation, does not get a user row.

Google is off when `GOOGLE_CLIENT_ID` or `GOOGLE_CLIENT_SECRET` is unset. The process still starts. Register the callback below on the Google client when the keys are set.

### Start

`POST /api/v1/auth/sign-in/social`

```json
{
  "provider": "google",
  "callbackURL": "https://app.example.com",
  "errorCallbackURL": "https://app.example.com"
}
```

`callbackURL` is the staff app origin (`STAFF_APP_URL`). The browser returns there after Google. A missing `callbackURL` or `errorCallbackURL` is filled with `STAFF_APP_URL`.

To accept an invitation, send the token from `/accept-invite?token=` as `additionalData.invitationToken`. The email link stays `<STAFF_APP_URL>/accept-invite?token=…`. It does not point at the API.

```json
{
  "provider": "google",
  "callbackURL": "https://app.example.com",
  "errorCallbackURL": "https://app.example.com",
  "additionalData": { "invitationToken": "0b6a7f3e-….Q2x…" }
}
```

The Google email must match the invited email. On success the invitation is accepted, the membership is created, and the person is signed in. `POST /api/v1/invitations/accept` still does not sign anyone in.

An existing staff password user with the same verified email stays one user. Google is added to that account.

### Callback

Google redirects the browser to `{APP_URL}/api/v1/auth/callback/google`. `APP_URL` is the API origin.

A failed browser sign-in redirects to `errorCallbackURL`, or to `STAFF_APP_URL` when the request did not send one. The query `error` is the message below with spaces turned into underscores. `no access` becomes `no_access`. When the person already has an account, `error_description` repeats that message with spaces.

An id-token sign-in (`idToken` on the same start route) does not redirect. A refusal while creating a new user is HTTP 401, code `OAUTH_LINK_ERROR`, and the message below. A refusal of an existing user is HTTP 403 with that message.

| Message | When |
| --- | --- |
| `no access` | The verified email is not staff and has no single pending invitation |
| `deactivated` | The membership is deactivated |
| `not a staff account` | The email is a tenant or parking attendant, or the invitation is for one of those roles |
| `unverified google email` | Google did not verify the email |
| `invite email mismatch` | The Google email is not the invited email |
| `invite invalid` | A token was sent, and it is malformed, or the callback state and the request body name different tokens |
| `invite expired` | The invitation is past its expiry |
| `invite revoked` | The invitation was revoked |
| `invite declined` | The invitation was declined |
| `invite already accepted` | The invitation was accepted and this person is not an active member of that organization |
| `invite ambiguous` | No token, and more than one pending invitation matches the email |

## Audit log

### `GET /api/v1/audit-events`

`members:update` (owner and admin; the catalog has no audit code yet). Read-only: no route edits or deletes an event, and the database refuses to. Every team, invitation and role change above writes exactly one event, in the same transaction as the change.

Query, all optional:

| Param | Values |
| --- | --- |
| `actorId` | User id of whoever made the change |
| `action` | `INVITATION_CREATED`, `INVITATION_RESENT`, `INVITATION_REVOKED`, `INVITATION_ACCEPTED`, `MEMBER_ROLE_CHANGED`, `MEMBER_DEACTIVATED`, `MEMBER_REACTIVATED`, `OWNERSHIP_TRANSFERRED`, `GOOGLE_ACCOUNT_LINKED`, `ROLE_CREATED`, `ROLE_UPDATED`, `ROLE_DUPLICATED`, `ROLE_ACTIVATED`, `ROLE_DEACTIVATED`, `ROLE_DELETED` |
| `from`, `to` | `YYYY-MM-DD`, inclusive Philippine days |
| `page`, `limit` | Default `1` and `10`; `limit` at most `50` |

Newest first. `data` is a `Page<AuditEvent>`:

```ts
type AuditEvent = {
  id: string
  action: string // one of the values above
  actor: { id: string | null; name: string | null; email: string | null } // as they were at the time
  target: { type: 'MEMBER' | 'INVITATION' | 'ROLE'; id: string; label: string | null } // ROLE: the role id and its name
  before: Record<string, unknown> | null
  after: Record<string, unknown> | null
  createdAt: string
}
```

```json
{
  "data": [
    {
      "id": "c41e…",
      "action": "MEMBER_ROLE_CHANGED",
      "actor": { "id": "5c1d…", "name": "Olive Reyes", "email": "olive@example.com" },
      "target": { "type": "MEMBER", "id": "8f0c…", "label": "Ana Cruz <ana@example.com>" },
      "before": { "role": "member", "roleName": "Member" },
      "after": { "role": "6f1c2a9e-4b7d-4c1e-9a3f-2d8b5e7c1a40", "roleName": "Leasing agent" },
      "createdAt": "2026-10-30T02:20:11.000Z"
    }
  ],
  "meta": { "total": 1, "page": 1, "limit": 10, "lastPage": 1 }
}
```

`before` and `after` for role events, with names as they were at the time:

| Action | `before` | `after` |
| --- | --- | --- |
| `MEMBER_ROLE_CHANGED` | `{ role, roleName }` | `{ role, roleName }`. Written for every role change, system or custom |
| `ROLE_CREATED` | `null` | `{ name, description, isActive, permissions }` |
| `ROLE_UPDATED` | The changed fields among `name`, `description`, `permissions`, as they were | The same fields, as they are now |
| `ROLE_DUPLICATED` | `null` | `{ name, description, isActive, permissions, sourceRoleId, sourceRoleName }`. The target is the copy |
| `ROLE_ACTIVATED`, `ROLE_DEACTIVATED` | `{ isActive }` | `{ isActive }` |
| `ROLE_DELETED` | `{ name, description, isActive, permissions }` | `null` |

For `INVITATION_ACCEPTED` the actor is the person who joined. `GOOGLE_ACCOUNT_LINKED` is written once per organization, when that person links Google. The target is their membership and `after` is `{ "providerId": "google" }`.

## Other changes in this phase

- `GET /api/v1/users` and `GET /api/v1/users/:id` only return people with a membership in the active organization.
- Better Auth's own membership routes are closed and answer `404`: `organization/invite-member`, `cancel-invitation`, `accept-invitation`, `reject-invitation`, `update-member-role`, `remove-member` and `leave`. So are its role routes: `organization/create-role`, `update-role`, `delete-role`, `list-roles` and `get-role`. Use the routes above.

## Errors (unwrapped)

A staff session without the code, or with no active organization, gets the same body as before, now with a `code`:

```json
{ "statusCode": 403, "message": "Insufficient permissions", "error": "ForbiddenException", "code": "FORBIDDEN", "path": "/api/v1/payments/…/void", "timestamp": "…" }
```

An error body carries `code` and `details` only when the API names them: the [role errors](#role-errors), `FORBIDDEN` above, and `UNAUTHORIZED` on a `401` without a session. Other errors keep the old shape.

One visible change: a Residence Care or parking session that calls a staff route now gets its app message (`Use the Residence Care mobile app.` or `Use the Leaseting Parking Terminal.`) instead of `Insufficient permissions`. The status is still `403`.
