# Privacy notice and consent API

Each organization has one privacy notice, kept as versions. Publishing adds the
next version; earlier versions stay readable and the database refuses edits and
deletes. A new organization starts with Leaseting's starter notice as version 1,
and `needsReview` stays `true` until someone publishes a version of their own.

A resident's consent is recorded per notice version, from one of two sources:

| `source` | Recorded when | Recorded by |
| --- | --- | --- |
| `STAFF_ATTESTED` | Staff save the onboarding wizard's Consent step, confirming the tenant read the notice and signed the printed form | The staff member |
| `TENANT_APP` | The resident taps agree in Residence Care | The resident's own login |

Consent records are append-only. Every publish and every consent writes an audit
event in the same transaction: `PRIVACY_NOTICE_PUBLISHED` (area `settings`) and
`PRIVACY_CONSENT_RECORDED` (area `tenants`, with `after.source` and
`after.noticeVersion`, and the resident's property where known).

## Notice text

Plain text with three conventions both apps render: a line starting with `## `
is a heading, a line starting with `- ` is a list item, and a blank line ends a
paragraph. Nothing else is markup. 40 to 20,000 characters.

## Staff routes

| Method | Path | Permission | Body / response |
| --- | --- | --- | --- |
| `GET` | `/privacy-notice` | `organization:view` | `{ current, versions, publicUrl, needsReview }`. `current` has `body`; `versions` (newest first) do not |
| `GET` | `/privacy-notice/versions/:version` | `organization:view` | One version with its `body`, or 404 |
| `POST` | `/privacy-notice/versions` | `organization:update` | `{ body }`. Publishes the next version and answers like `GET /privacy-notice`. 400 when the text is unchanged (adopting the starter as it stands is allowed); 409 when someone published first |
| `GET` | `/residents/:residentId/privacy-consents` | `residents:view` | `{ currentNotice, current: { accepted, staffAttestedAt, tenantAppAt }, consents }`, newest first |

A version:

```json
{
  "id": "5f0c8d8a-3c9e-4f53-8b1d-2b0a9b2f6a11",
  "version": 2,
  "isStarter": false,
  "publishedAt": "2026-11-03T03:00:00.000Z",
  "publishedBy": { "id": "c7b8e8b3-…", "name": "Leaseting Admin", "email": "admin@leaseting.com" },
  "body": "Icarus.Automation (\"we\") manages the property you rent or own…"
}
```

`publishedBy` is `null` for the starter. `publicUrl` is
`{STAFF_APP_URL}/privacy/{organization slug}` and never changes.

## Onboarding

The wizard's steps are now `overview`, `resident`, `consent`, `requirements`,
`lease-terms`, `deposit`, `contract`, `move-in-payment`, `turnover`.

- `PATCH /onboardings/:id/steps/consent` with
  `{ "data": { "attested": true, "noticeVersionId": "<current version id>" } }`
  records a `STAFF_ATTESTED` consent for the onboarding's tenant, in the same
  transaction as the step. `attested` must be `true`; a version that is no
  longer current answers 409. Saving again for the same tenant and version adds
  nothing.
- `requirements` answers 409 until that consent is on record for the current
  tenant. Changing the tenant clears the consent step.
- Every onboarding detail carries
  `privacy: { notice: { id, version, publishedAt, publicUrl }, consent: { id, noticeVersion, recordedAt, recordedBy } | null }`.

## Residence Care routes

| Method | Path | Body / response |
| --- | --- | --- |
| `GET` | `/portal/me` | Adds `privacyNotice: { id, version, publishedAt, publicUrl, consentRequired }`. `consentRequired` is `true` until the resident agrees to the current version in the app |
| `GET` | `/portal/privacy-notice` | `{ id, version, publishedAt, publicUrl, organizationName, body, agreedAt }` |
| `POST` | `/portal/privacy-notice/consent` | `{ noticeVersionId }`. Records `TENANT_APP` and answers like the GET. 409 when a newer version came out; agreeing twice keeps the first record |

Both privacy routes need the password changed first, like the rest of the portal.

## Public route

`GET /public/privacy-notices/:slug` needs no session and answers
`{ organization: { name, logo }, version, publishedAt, body }` for the current
version, or 404.

## Tenants

`POST /residents/:id/restore` (`residents:manage`) brings an archived tenant
back and records `RESIDENT_RESTORED`.
