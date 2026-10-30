# Staff access (leaseting-client)

Contract for gating the staff web app by permission instead of by role name, and for managing the team: a `permissions` array on `GET /api/v1/users/me`, `GET /api/v1/access/catalog` for labels and groups, the [team](#team-members) and [invitation](#invitations) routes, and the [audit log](#audit-log).

Roles stay `owner`, `admin` and `member`; `tenant` and `parking_attendant` stay locked to their apps. There are no custom roles and no property limits yet.

## Permission codes

A code is `area:action`, e.g. `payments:void`. Every staff route on the API requires one or more codes, checked in the session's active organization. Treat codes as opaque strings, and ignore a code you do not know: the server is the authority and may add codes later.

## `GET /api/v1/users/me`

Any signed-in session (staff, Residence Care, parking terminal). Unchanged except for `permissions`.

```ts
type Me = {
  id: string
  name: string
  displayName: string
  email: string
  image?: string | null
  role?: string | null // platform role on the user, 'admin' = super admin
  organizationRole: string | null
  audience: 'staff' | 'tenant' | 'parking'
  permissions: string[] // new
  features: { sms: boolean }
}
```

`permissions` lists the codes the caller holds in the active organization, in catalog order. It is `[]` for tenant and parking attendant accounts, for a staff account with no active organization, and for the platform super admin.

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
| `roles:manage` | no route yet |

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
- `roles` are the system roles. Show a role whose `audience` is not `staff` as locked: it can never be given to staff.

Example `data` (abridged to one group and two roles):

```json
{
  "groups": [
    {
      "id": "payments",
      "label": "Payments",
      "permissions": [
        { "code": "payments:view", "label": "View payments", "description": "See payments, proof of payment, and the accounts tenants pay into.", "scopable": true },
        { "code": "payments:void", "label": "Void payments", "description": "Reverse a confirmed payment. The payment and the reason stay in its history.", "scopable": true }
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

## Team members

Every route acts on the session's active organization; ids from another organization answer `404`. Success bodies come in the usual `{ statusCode, message, data }` envelope; the examples show `data`.

```ts
type Member = {
  id: string // membership id: the one these routes take
  userId: string
  name: string
  email: string
  image: string | null
  role: 'owner' | 'admin' | 'member' | 'tenant' | 'parking_attendant'
  audience: 'staff' | 'tenant' | 'parking'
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
- Admins act on members only. Changing, deactivating or reactivating an admin or owner takes the owner.
- Nobody gives a role above their own.
- The organization always keeps an active owner.
- Tenants and parking attendants are listed but not managed here: their access stays on the tenant and parking attendant pages.

### `GET /api/v1/members`

`members:view` (owner, admin, member). Query, all optional:

| Param | Values |
| --- | --- |
| `q` | Matches name or email, case-insensitive |
| `role` | `owner`, `admin`, `member`, `tenant`, `parking_attendant` |
| `status` | `ACTIVE`, `DEACTIVATED` |
| `audience` | `staff`, `tenants`, `attendants` |
| `page`, `limit` | Default `1` and `10`; `limit` at most `50` |

Sorted by name. `data` is a `Page<Member>`:

```json
{
  "data": [
    { "id": "8f0c…", "userId": "5c1d…", "name": "Ana Cruz", "email": "ana@example.com", "image": null, "role": "admin", "audience": "staff", "status": "ACTIVE", "deactivatedAt": null, "joinedAt": "2026-10-30T02:15:00.000Z" }
  ],
  "meta": { "total": 1, "page": 1, "limit": 10, "lastPage": 1 }
}
```

### `PATCH /api/v1/members/:memberId/role`

`members:update` (owner, admin). Body:

```json
{ "role": "admin" }
```

`role` is `admin` or `member`. Returns the updated `Member`. `409` when the person already has that role.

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

Invitations add staff only, as `admin` or `member`, and expire after 7 days. One open invitation per email: resend or revoke it rather than inviting again.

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

The call does not sign anyone in: follow it with `POST /api/v1/auth/sign-in/email`.

Errors for both public routes:

| Status | Message |
| --- | --- |
| `404` | `This invitation link is not valid. It may have been replaced by a newer invitation email.` |
| `410` | `This invitation has expired. Ask the person who invited you to send it again.` |
| `410` | `This invitation was revoked. Ask the person who invited you for a new one.` |
| `409` | `This invitation was already accepted. Sign in instead.` |
| `401` | `That password does not match the Leaseting account for this email.` (accept only) |
| `400` | `Enter your name to create your account.` (accept only) |

## Audit log

### `GET /api/v1/audit-events`

`members:update` (owner and admin; the catalog has no audit code yet). Read-only: no route edits or deletes an event, and the database refuses to. Every team and invitation change above writes exactly one event, in the same transaction as the change.

Query, all optional:

| Param | Values |
| --- | --- |
| `actorId` | User id of whoever made the change |
| `action` | `INVITATION_CREATED`, `INVITATION_RESENT`, `INVITATION_REVOKED`, `INVITATION_ACCEPTED`, `MEMBER_ROLE_CHANGED`, `MEMBER_DEACTIVATED`, `MEMBER_REACTIVATED`, `OWNERSHIP_TRANSFERRED` |
| `from`, `to` | `YYYY-MM-DD`, inclusive Philippine days |
| `page`, `limit` | Default `1` and `10`; `limit` at most `50` |

Newest first. `data` is a `Page<AuditEvent>`:

```ts
type AuditEvent = {
  id: string
  action: string // one of the values above
  actor: { id: string | null; name: string | null; email: string | null } // as they were at the time
  target: { type: 'MEMBER' | 'INVITATION'; id: string; label: string | null }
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
      "before": { "role": "member" },
      "after": { "role": "admin" },
      "createdAt": "2026-10-30T02:20:11.000Z"
    }
  ],
  "meta": { "total": 1, "page": 1, "limit": 10, "lastPage": 1 }
}
```

For `INVITATION_ACCEPTED` the actor is the person who joined.

## Other changes in this phase

- `GET /api/v1/users` and `GET /api/v1/users/:id` only return people with a membership in the active organization.
- Better Auth's own membership routes are closed and answer `404`: `organization/invite-member`, `cancel-invitation`, `accept-invitation`, `reject-invitation`, `update-member-role`, `remove-member` and `leave`. Use the routes above.

## Errors (unwrapped)

A staff session without the code, or with no active organization, gets the same body as before:

```json
{ "statusCode": 403, "message": "Insufficient permissions", "error": "ForbiddenException", "path": "/api/v1/payments/…/void", "timestamp": "…" }
```

One visible change: a Residence Care or parking session that calls a staff route now gets its app message (`Use the Residence Care mobile app.` or `Use the Leaseting Parking Terminal.`) instead of `Insufficient permissions`. The status is still `403`.
