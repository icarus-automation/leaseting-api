# Staff organization (leaseting-client)

Contract for the staff Settings company block. Implement the client from this note plus the running API. Do not explore Better Auth organization routes for this screen.

The resource is the signed-in staff user's active organization. There is no `:id`. The server always reads and writes `organizations.id = session.activeOrganizationId`. You never send an organization id.

This phase is two JSON routes. No multipart. No org create or delete. No Kit or SOA letterhead change. `/api/v1/internal/organizations` stays operator provision.

## Auth mode per route

| Route | Auth |
| --- | --- |
| `GET /api/v1/organization` | Staff Better Auth session. Organization roles `owner`, `admin`, or `member`. Active organization required. |
| `PATCH /api/v1/organization` | Same session. Organization roles `owner` or `admin` only. |

Send either

- `Authorization: Bearer <token>` from the `set-auth-token` sign-in header, or
- the Better Auth session cookie, with `credentials: 'include'`.

Both may be sent together. Parking and Residence Care sessions are rejected (`403`). A staff session with no active organization returns `403` `Insufficient permissions`. Missing or invalid session is `401` JSON. A `member` who PATCHes gets `403` (PATCH needs `organization:update`, see `docs/fe-access-api.md`). Errors are not wrapped in the Success envelope.

Do not call `POST /api/v1/auth/organization/update` or `GET /api/v1/auth/organization/get-full-organization` from this screen. Those routes are unwrapped, skip Nest validation, and do not carry address.

## Phase-needed endpoints

`Content-Type: application/json`

Successful bodies are wrapped

```json
{ "statusCode": 200, "message": "Success", "data": { } }
```

`data` is the organization object below. Read `data`, not the root.

| Method | Path | When |
| --- | --- | --- |
| `GET` | `/api/v1/organization` | Settings company block loads, including for members who cannot save |
| `PATCH` | `/api/v1/organization` | Owner or admin taps Save |

There is no POST, no DELETE, and no `/organization/profile`.

### `data` fields

| Field | GET | PATCH body | Notes |
| --- | --- | --- | --- |
| `id` | string | omit | Active organization id. Read-only. |
| `name` | string | optional string | Company name. 2 to 120 characters after trim. Cannot be `null`. |
| `addressLine` | string or `null` | optional string or `null` | Company street line. 2 to 200 after trim, or `null` to clear. `""` is treated as `null`. |
| `city` | string or `null` | optional string or `null` | Company city. 2 to 100 after trim, or `null` to clear. `""` is treated as `null`. Same name as property `city`. |
| `logo` | string or `null` | optional string or `null` | Opaque branding string (absolute URL or media path). Max 2048. `null` clears. No file upload in this phase. |

Omit a PATCH key to leave that column unchanged. Send `null` to clear `addressLine`, `city`, or `logo`. Extra keys (`slug`, `metadata`, `id`) are `400`.

A second identical PATCH is `200` with the same `data`. The server does not write when every sent field already matches.

### Example GET success body

```json
{
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "3f1c0a7e-2b8d-4c5a-9e11-0a1b2c3d4e5f",
    "name": "Icarus.Automation",
    "addressLine": null,
    "city": null,
    "logo": null
  }
}
```

### Example PATCH success body

```json
{
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "3f1c0a7e-2b8d-4c5a-9e11-0a1b2c3d4e5f",
    "name": "Icarus.Automation",
    "addressLine": "624 Quezon Ave.",
    "city": "Quezon City",
    "logo": "https://api.leaseting.com/api/v1/media/organization-logos/icarus.png"
  }
}
```

Clear the logo only with `{ "logo": null }`. PATCH response `data.logo` is then `null`. Name and address are unchanged.

### Error shapes (unwrapped)

`message` is a string or a string array. `error` is the exception name or Nest label (`UnauthorizedException`, `ForbiddenException`, `Bad Request`).

```json
{ "statusCode": 401, "message": "Unauthorized", "error": "UnauthorizedException", "path": "/api/v1/organization", "timestamp": "…" }
```

```json
{ "statusCode": 403, "message": "Insufficient permissions", "error": "ForbiddenException", "path": "/api/v1/organization", "timestamp": "…" }
```

```json
{ "statusCode": 400, "message": ["property slug should not exist"], "error": "Bad Request", "path": "/api/v1/organization", "timestamp": "…" }
```

## Call sites

The client owns one helper. It unwraps `data` and never takes an organization id.

```ts
type Organization = {
  id: string
  name: string
  addressLine: string | null
  city: string | null
  logo: string | null
}

type OrganizationPatch = {
  name?: string
  addressLine?: string | null
  city?: string | null
  logo?: string | null
}

type Success<T> = { statusCode: number; message: 'Success'; data: T }

async function getOrganization(init: RequestInit): Promise<Organization> {
  const res = await fetch('/api/v1/organization', { ...init, method: 'GET' })
  if (!res.ok) throw await res.json()
  const body = (await res.json()) as Success<Organization>
  return body.data
}

async function updateOrganization(
  patch: OrganizationPatch,
  init: RequestInit,
): Promise<Organization> {
  const res = await fetch('/api/v1/organization', {
    ...init,
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...init.headers },
    body: JSON.stringify(patch),
  })
  if (!res.ok) throw await res.json()
  const body = (await res.json()) as Success<Organization>
  return body.data
}
```

### 1. Settings company block loads

Member, admin, and owner all call GET. The template binds `organization`. Hide Save when `organizationRole === 'member'`.

```ts
const organization = await getOrganization({ credentials: 'include' })
companyForm.reset({
  name: organization.name,
  addressLine: organization.addressLine ?? '',
  city: organization.city ?? '',
  logo: organization.logo ?? '',
})
```

### 2. Owner or admin saves the form

Send the four editable fields from the form, not a dirty-field subset. A second Save with no edits is a no-op `200`. Replace local state with the PATCH `data`. Do not follow with a GET.

```ts
const saved = await updateOrganization(
  {
    name: companyForm.value.name,
    addressLine: companyForm.value.addressLine || null,
    city: companyForm.value.city || null,
    logo: companyForm.value.logo || null,
  },
  { credentials: 'include' },
)
companyForm.reset({
  name: saved.name,
  addressLine: saved.addressLine ?? '',
  city: saved.city ?? '',
  logo: saved.logo ?? '',
})
```

### 3. Member taps Save anyway

GET already succeeded. PATCH must fail. Show the API `message`. Do not retry as Better Auth `organization/update`.

```ts
try {
  await updateOrganization({ name: 'Nope' }, { credentials: 'include' })
} catch (err) {
  if (isHttpError(err) && err.statusCode === 403) {
    toast.error('Only owners and admins can change company details.')
    return
  }
  throw err
}
```
