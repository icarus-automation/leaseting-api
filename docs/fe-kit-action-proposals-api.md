# Kit action proposals API: staff web

What the staff client needs to show Kit's proposal cards and let the user confirm or cancel them. Kit never changes records during a chat turn. When the user asks it to bill someone, the reply carries a `PENDING` proposal, and nothing is billed until the user confirms it. The only action type today is `CREATE_BILL`.

Paths sit under `/api/v1`. A JSON success body is `{ statusCode, message: "Success", data }`. SSE `data` is not wrapped. Timestamps are ISO 8601 strings. `dueDate` is `YYYY-MM-DD`. `amount` is a two-decimal string.

## Auth and permissions

Staff session with an active organization, as for every Kit route.

- The routes need `kit:use`.
- Confirming or cancelling a `CREATE_BILL` proposal also needs `bills:manage`. Show the Confirm and Cancel buttons only when the user has it. Without it, Kit proposes nothing and says the user can't create bills.
- A proposal belongs to the conversation it was made in. Only that conversation's user, in its organization, can see or settle it. Anyone else gets `404`.
- Confirming creates the bill exactly as the Bills page does, as the confirming user: the same checks, property limits and audit log entry.

## Status values

| `status` | Meaning | Buttons |
| --- | --- | --- |
| `PENDING` | Waiting for the user. Proposals do not expire. | Confirm, Cancel |
| `CONFIRMED` | The bill was created. `billId` and `confirmedAt` are set. | None. Link to the bill. |
| `CANCELLED` | It will never run. `cancelledAt` is set. | None |

A proposal is settled once. When the user asks Kit in chat to change an open proposal, Kit cancels that one and adds a new `PENDING` proposal on its new reply. Reload the conversation, or patch the old card to `CANCELLED`, when `done` arrives.

## The proposal object

Every assistant message has `actionProposals`, an array that is empty for most replies. It appears in:

- the SSE `done` event of `POST /kit/conversations/stream` (in `conversation.messages[]`) and of `POST /kit/conversations/:id/messages/stream` (in `message` and `messages[]`)
- `GET /kit/conversations/:id`, in `messages[]`, with each proposal's current status

```json
{
  "id": "6f0d3a52-1a8e-4c1e-9b7a-3d2f1c0e9a11",
  "type": "CREATE_BILL",
  "status": "PENDING",
  "billId": null,
  "createdAt": "2026-12-24T07:15:58.943Z",
  "confirmedAt": null,
  "cancelledAt": null,
  "bill": {
    "kind": "LEASE",
    "leaseId": "1c9e7b2a-5d4f-4e3a-8b1c-0a9f8e7d6c5b",
    "ownershipId": null,
    "chargeItemId": null,
    "type": "RENT",
    "label": "Rent",
    "amount": "18000.00",
    "dueDate": "2027-01-05",
    "notes": null,
    "tenant": { "id": "3a2b1c0d-9e8f-4a7b-b6c5-d4e3f2a1b0c9", "name": "Maria Santos" },
    "unit": { "id": "7e6d5c4b-3a29-4180-9f7e-6d5c4b3a2918", "unitNo": "4B" },
    "property": { "id": "9f8e7d6c-5b4a-4392-8170-6f5e4d3c2b1a", "name": "Mabini Residences" }
  }
}
```

`bill` is what confirming creates:

- `kind` is `LEASE` (a bill on a lease), `DEPOSIT` (a refundable deposit on a lease, such as a Security Deposit) or `OWNERSHIP` (a bill to a unit owner). `leaseId` is set for `LEASE` and `DEPOSIT`, and `ownershipId` for `OWNERSHIP`.
- `type` is a bill type other than `PARKING_PASS`. `label` is the bill's name as the Bills page shows it: the charge item's name, or the type's label.
- `chargeItemId` is set when the bill is for a charge item, and always for `DEPOSIT`.

## `POST /kit/action-proposals/:id/confirm`

No body. Creates the bill and returns the proposal as `CONFIRMED`, with `billId` set. Confirming a `CONFIRMED` proposal again, including a double click or a retry, returns it unchanged and creates no second bill.

```json
{
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "6f0d3a52-1a8e-4c1e-9b7a-3d2f1c0e9a11",
    "type": "CREATE_BILL",
    "status": "CONFIRMED",
    "billId": "0b1c2d3e-4f50-4a61-8b72-93a4b5c6d7e8",
    "createdAt": "2026-12-24T07:15:58.943Z",
    "confirmedAt": "2026-12-24T07:16:20.512Z",
    "cancelledAt": null,
    "bill": { "kind": "LEASE", "label": "Rent", "amount": "18000.00", "dueDate": "2027-01-05", "...": "as in the proposal" }
  }
}
```

If the Bills page would refuse the bill now, confirm answers with that same error, and the proposal stays `PENDING`. Examples: the lease was terminated, the charge item was archived, or the property is outside the user's limits. The user can then cancel it or ask Kit for a corrected one.

## `POST /kit/action-proposals/:id/cancel`

No body. Returns the proposal as `CANCELLED`. Cancelling a `CANCELLED` proposal again returns it unchanged.

```json
{
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "6f0d3a52-1a8e-4c1e-9b7a-3d2f1c0e9a11",
    "type": "CREATE_BILL",
    "status": "CANCELLED",
    "billId": null,
    "createdAt": "2026-12-24T07:15:58.943Z",
    "confirmedAt": null,
    "cancelledAt": "2026-12-24T07:16:31.004Z",
    "bill": { "kind": "LEASE", "label": "Rent", "amount": "18000.00", "dueDate": "2027-01-05", "...": "as in the proposal" }
  }
}
```

## Errors

Error bodies are `{ statusCode, message, error, code?, path, timestamp }`. Show `message` to the user as it is.

| Status | When | `message` |
| --- | --- | --- |
| `400` | `:id` is not a UUID | `Validation failed (uuid is expected)` |
| `403` | No `kit:use` (`code: "FORBIDDEN"`) | `Insufficient permissions` |
| `403` | No `bills:manage` | `You don't have permission to create bills. An owner or admin can give you the Manage bills permission.` |
| `404` | Not the user's proposal, or not in the active organization | `Proposal not found` |
| `409` | Confirming a `CANCELLED` proposal | `This proposal was cancelled, so it can't be confirmed. Ask Kit to prepare the bill again.` |
| `409` | Cancelling a `CONFIRMED` proposal | `This bill was already created, so its proposal can no longer be cancelled. To undo it, cancel the bill in Bills.` |
| Any | Confirm refused by the bill rules | The Bills page's own message, such as `This lease is terminated, so it takes no new deposits.` |

```json
{
  "statusCode": 409,
  "message": "This proposal was cancelled, so it can't be confirmed. Ask Kit to prepare the bill again.",
  "error": "Conflict",
  "path": "/api/v1/kit/action-proposals/6f0d3a52-1a8e-4c1e-9b7a-3d2f1c0e9a11/confirm",
  "timestamp": "2026-12-24T07:17:02.118Z"
}
```

After a `409`, reload the conversation: the card's real status is there.
