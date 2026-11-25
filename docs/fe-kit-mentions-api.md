# Kit tenant mentions API

In Kit chat a user types `@` and picks a tenant from a list. The pick travels
with the message by id, and Kit reads that tenant's records by id, never by
name, so two tenants who share a name cannot be confused. Only tenants are
mentionable; units, bills and the rest are not.

Every route needs `kit:use`. Scope is the same everywhere: active (not
archived) tenants of the caller's organization, within the caller's property
limits when they have any. A tenant with no lease or ownership yet belongs to no
property, so every staff member can see them, as on the Tenants screen.

## The picker

`GET /kit/residents?search=<text>` lists up to 8 tenants, sorted by name. Each
search word must match the first name, the last name, or the start of a unit
number on one of their leases. An empty `search` lists the first 8.

```json
[
  { "id": "0ac3…", "name": "Maria Santos", "unitNo": "A1", "propertyName": "Lakeview Residences" },
  { "id": "9f3c…", "name": "Maria Santos", "unitNo": "102", "propertyName": "Brickstone Boarding House" }
]
```

`unitNo` and `propertyName` are the tenant's current home: the lease or
ownership in force today, else their most recent one, else `null`.

## Sending a message with mentions

The chat routes (`POST /kit/conversations`, `/kit/conversations/stream`,
`/kit/conversations/:id/messages` and `/messages/stream`) take an optional
`mentions` beside `content`:

```json
{
  "content": "Create a notice of late payment for @[Maria Santos](resident:0ac3…)",
  "mentions": ["0ac3…"]
}
```

- Each mention sits in `content` as `@[Name](resident:<id>)`. The name may not
  contain `[`, `]` or a line break.
- `mentions` lists each mentioned id once (at most 10), and must be exactly the
  ids of the tokens in `content`. Leave it out when there are none.
- `content` may be up to 4,000 characters with its tokens. Read as plain names,
  it must stay under 2,000.

The server checks every id before Kit reads anything or anything is saved, and
answers before a stream opens:

| Status | `code` | When |
| --- | --- | --- |
| 400 | `KIT_MENTIONS_MISMATCH` | `mentions` and the tokens in `content` differ |
| 403 | `KIT_MENTION_OUT_OF_SCOPE` | Any id is archived, in another organization, outside the caller's properties, or does not exist. One answer for all four, and the whole message is refused |

The stored message keeps the tokens, each rewritten with the name on record.
`GET /kit/conversations/:id` returns them as stored, so the client draws chips
again on reload. Conversation titles use plain names.

## How Kit uses them

- A mentioned tenant's id, name and unit reach Kit in place of a name lookup.
  Every dataset that reads tenant records (balances, unpaid bills, payments,
  leases, the tenant directory) filters by those ids.
- A name typed without `@` is looked up within the same scope. One match is used
  by id. When several tenants fit a name Kit replies listing them, with unit
  and property, and asks the user to pick one with `@`. It builds nothing until
  they do. A tie is settled when exactly one of them was mentioned earlier in
  the conversation.
- A letter or notice to two or more mentioned tenants becomes one document per
  tenant. Each is its own assistant message with its own document. A list or
  spreadsheet stays one file covering all of them.
- Refining a document reads its tenant by id again and checks the scope again.

## Stream change

The stream's `done` event for a follow-up now carries `messages` (every
assistant message of the turn) beside `message` (the first). A new conversation
still carries `conversation`, whose messages include every reply. A client that
reads only `message` sees the first file. The others appear when the
conversation reloads.

## Seed

`prisma/seeds/prod.ts` adds Lakeview Residences (Taguig) with two tenancies:

- A1 Maria Santos, 20 days overdue, who shares her name with Brickstone 102
  Maria Santos;
- A2 Joy Mendoza, due in six days.

It also adds Paolo Cruz (`paolo.cruz@leaseting.com` / `SEED_PASSWORD` or
`staff123`), a member limited to Brickstone Boarding House. His picker never
lists Lakeview tenants, and a message naming one by id gets the 403 above.
