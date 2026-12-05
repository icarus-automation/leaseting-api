# Morning brief

Kit's morning brief on the Dashboard: what needs attention today at one property. There is one brief per property per day, and everyone who may see it sees the same one. Kit's chat answers "what's urgent today?" from the same attention query, so the brief and Ask Kit always list the same items.

A success body is `{ statusCode, message: "Success", data }`. Dates are `YYYY-MM-DD` on the organization's calendar (its brief time zone). Money is a two-decimal peso string. Timestamps are ISO 8601.

## What goes on the list

Every item and number comes from the attention query, never from the model. Kit only writes the headline and the one-sentence "why" for each item. Each sentence is checked against the item's facts. A sentence that states anything the query did not return, or a model call that fails or times out, falls back to plain template text. The brief never goes blank.

| Kind | Listed when |
| --- | --- |
| `overdue_bill` | Unpaid balance and the due date has passed |
| `bill_due_soon` | Unpaid balance and due within the next 3 days |
| `payment_review` | A tenant's payment submission is waiting for review |
| `work_order` | Reopened by the tenant (urgent), open 3+ days and not started, or in progress 7+ days |
| `lease_ending` | Active lease ending within 30 days |
| `parking_shift` | The terminal's last closed shift has a cash variance or is not verified yet |

Vacant units are counted in `counts`, never listed. Items are ordered most pressing first, at most 5 per kind. The rest are counted in `overflow`.

A brief is written at the organization's send time (default 06:00 in `Asia/Manila`). A scheduled job checks every 15 minutes and writes briefs for organizations whose send time has passed on their local date, so a changed time applies the same day. Reading the briefs (`GET`) first compares each one with the live attention query and rewrites any whose items changed. An item that drops off moves to `resolved`.

## Auth

| Route | Permission |
| --- | --- |
| `GET /morning-briefs` | `morning_brief:view` |
| `POST /morning-briefs/refresh` | `morning_brief:view` |
| `POST /morning-briefs/:id/read` | `morning_brief:view` |
| `GET /morning-briefs/settings` | `organization:view` |
| `PATCH /morning-briefs/settings` | `organization:update` |

`morning_brief:view` ("View morning brief") is granted to owner and admin. A custom role can be given it. A caller limited to some properties sees only those briefs, and a `propertyId` outside them is 403.

Item links are not filtered by permission: everyone who may see the brief sees every item. The client links an item only when the viewer may open that record:

| `link.type` | Page | Permission |
| --- | --- | --- |
| `bill` | `/bills/:id` | `bills:view` |
| `payment_submission` | `/bills/submissions?review=:id` | `payment_submissions:view` |
| `work_order` | `/work-orders?request=:id` | `maintenance_requests:view` |
| `lease` | `/leases/:id` | `leases:view` |
| `parking_shift` | `/parking` | `parking:view` |

## `GET /api/v1/morning-briefs`

Today's briefs for the caller's properties, brought up to date with the live records first.

| Query | Type | Notes |
| --- | --- | --- |
| `propertyId` | uuid | Optional. Only that property's brief. |

### Response `data`

| Field | Type |
| --- | --- |
| `enabled` | boolean. False: `briefs` is empty |
| `sendTime` | string, `HH:mm` on a 24-hour clock |
| `timeZone` | string, IANA zone |
| `date` | string, `YYYY-MM-DD`. The organization's today |
| `due` | boolean. True once today's send time has passed. Before then, `briefs` holds only briefs already written today (from a refresh) |
| `briefs` | array of `MorningBrief`, by property name |

`MorningBrief`:

| Field | Type |
| --- | --- |
| `id` | uuid |
| `propertyId` | uuid |
| `propertyName` | string |
| `date` | string, `YYYY-MM-DD` |
| `headline` | string. One sentence |
| `counts` | `overdueBills`, `dueSoonBills`, `paymentReviews`, `workOrders`, `leasesEnding`, `parkingShifts`, `vacantUnits`, `totalUnits` (numbers), `overdueAmount`, `dueSoonAmount` (strings) |
| `items[]` | `{ key, kind, title, why, link: { type, id } }`. `key` is stable across rewrites |
| `overflow[]` | `{ kind, count, label }`. `label` reads "3 more overdue bills" |
| `resolved[]` | `{ key, kind, title, outcome, link }`. At most 8. `outcome` reads "Paid.", "Approved.", "No longer needs attention." |
| `writer` | `KIT` when any sentence is Kit's, `TEMPLATE` when all are template text |
| `generatedAt` | timestamp of the last write |
| `readAt` | timestamp, or null. When this caller opened the brief in full |

## `POST /api/v1/morning-briefs/refresh`

Body `{ "propertyId": "<uuid>" }`. Writes the property's brief again from the live records and returns the `MorningBrief`. A second refresh within 30 seconds returns the brief just written. With the brief turned off: 409, "The morning brief is turned off. An admin can turn it on in Settings, under Organization."

## `POST /api/v1/morning-briefs/:id/read`

The caller opened the brief in full. 204. The Dashboard card shows compact for this caller until the next day's brief. Another property's brief, or tomorrow's, is unread again.

## `GET /api/v1/morning-briefs/settings`

`{ enabled, sendTime, timeZone }`. An organization that never saved settings reads `{ enabled: true, sendTime: "06:00", timeZone: "Asia/Manila" }`.

## `PATCH /api/v1/morning-briefs/settings`

Any of `enabled` (boolean), `sendTime` (`HH:mm`, 24-hour), `timeZone` (IANA zone, such as `Asia/Manila`). Returns the saved settings. A change is written to the audit log. It counts from the scheduler's next 15-minute check.

## Ask Kit

Questions like "what's urgent today?", "what needs my attention?", or "anything I should worry about?" read the `attention` dataset. The reply lists the same items as the brief, grouped by property, with a pointer to the Dashboard. A caller without `morning_brief:view` is told so instead of getting the list.

When a records lookup fails, Kit says so in one plain sentence and gives one next step. The Icarus.Automation support source is offered only after 2 failed lookups in the same conversation, or when the user asks for support. Every failed dataset is logged with its name and reason.
