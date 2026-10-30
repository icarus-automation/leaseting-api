# Staff access (leaseting-client)

Contract for gating the staff web app by permission instead of by role name. Two pieces: a `permissions` array on `GET /api/v1/users/me`, and `GET /api/v1/access/catalog` for labels and groups.

This phase changes no one's access. Roles stay `owner`, `admin` and `member`; `tenant` and `parking_attendant` stay locked to their apps. There are no custom roles, no member management routes and no property limits yet.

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
| `members:invite`, `members:update`, `members:deactivate`, `roles:manage` | no route yet |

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

## Errors (unwrapped)

A staff session without the code, or with no active organization, gets the same body as before:

```json
{ "statusCode": 403, "message": "Insufficient permissions", "error": "ForbiddenException", "path": "/api/v1/payments/…/void", "timestamp": "…" }
```

One visible change: a Residence Care or parking session that calls a staff route now gets its app message (`Use the Residence Care mobile app.` or `Use the Leaseting Parking Terminal.`) instead of `Insufficient permissions`. The status is still `403`.
