# Ask Kit reply streaming (leaseting-client)

Contract for the Ask Kit (`/kit`) reply stream. Implement the client from this note plus the running API. Do not explore leaseting-api.

JSON conversation routes (`POST /api/v1/kit/conversations` and `POST /api/v1/kit/conversations/:id/messages`) stay as they are. This phase only needs the two stream endpoints below. `/document` and ordinary Q&A use those same two routes; file generation is still the existing pending-document poll.

## Auth mode per route

Both stream routes use the same staff session as the rest of Kit:

| Route | Auth |
| --- | --- |
| `POST /api/v1/kit/conversations/stream` | Staff Better Auth session. Organization roles `owner`, `admin`, or `member`. Active organization required. |
| `POST /api/v1/kit/conversations/:id/messages/stream` | Same. Conversation must belong to the signed-in user. |

Send either:

- `Authorization: Bearer <token>` from the `set-auth-token` sign-in header, or
- the Better Auth session cookie, with `credentials: 'include'`.

Both may be sent together. Parking and Residence Care sessions are rejected (`403`). A staff session with no active organization returns `403` `No active organization selected for this request`. Missing/invalid session is `401` JSON (the Success envelope is not used on errors).

`:id` must be a UUID or the handler returns `400` JSON before the stream starts.

## Phase-needed endpoints

`Content-Type: application/json`

```json
{ "content": "How do I record a partial payment?" }
```

`content` is a string, 1–2000 characters.

| Method | Path | When |
| --- | --- | --- |
| `POST` | `/api/v1/kit/conversations/stream` | First message in a new conversation |
| `POST` | `/api/v1/kit/conversations/:id/messages/stream` | Follow-up in an existing conversation |

Successful streams are **not** wrapped in `{ statusCode, message: "Success", data }`. The HTTP status is `200` once the first SSE event is written. In-stream failures use `event: error` on that same `200` body.

Errors that happen **before** the first event (validation, `401`/`403`, unknown conversation, router failure) stay ordinary JSON:

```json
{ "statusCode": 404, "message": "Conversation not found", "error": "Not Found", "path": "/api/v1/kit/conversations/…/messages/stream", "timestamp": "…" }
```

### Document poll (existing, needed when `mode` is `document`)

| Method | Path | Auth |
| --- | --- | --- |
| `GET` | `/api/v1/kit/documents/:id` | Same staff session as above |
| `GET` | `/api/v1/kit/documents/:id/download` | Same. Only after `status` is `READY`. |

`GET /kit/documents/:id` **is** wrapped in the Success envelope. `data.document.status` is `PENDING` \| `READY` \| `FAILED`.

## SSE events

`Content-Type: text/event-stream; charset=utf-8`

Each event is:

```
event: <name>
data: <json>

```

(`data` is one JSON object, then a blank line.)

| `event` | `data` fields | Status values |
| --- | --- | --- |
| `started` | `status`, `mode`, optional `conversationId` | `status`: `started`. `mode`: `chat` \| `document`. `conversationId` is present on follow-up streams only. |
| `delta` | `text` | Incremental assistant text. **Append** each `text` chunk. Chat mode only. |
| `done` | `status`, plus `conversation` (new thread) or `message` (follow-up) | `status`: `complete` |
| `error` | `status`, `message` | `status`: `error`. `message` is a human string. Stop appending and surface it. |

`mode` is chosen after routing, before any `delta`:

- `chat` — ordinary Q&A. Facts from records stay on the server (the `RECORDS` prompt). Only the assistant reply streams. Persist happens after the last delta; `done` is the first time new ids are guaranteed.
- `document` — `/document …` or a natural export/notice request. No `delta` events. `done` returns the same pending turn as the JSON routes (`document.status` is `PENDING`). Poll `GET /api/v1/kit/documents/:id` until `READY` or `FAILED`. Do not invent a second file format.

Closing the request mid-`chat` stream cancels generation. The server does not persist that turn.

### `done` shapes

New conversation (`POST …/kit/conversations/stream`):

```ts
{
  status: 'complete'
  conversation: {
    id: string
    title: string
    updatedAt: string // ISO
    messages: Array<{
      id: string
      role: 'USER' | 'ASSISTANT'
      content: string
      createdAt: string // ISO
      document?: {
        id: string
        status: 'PENDING' | 'READY' | 'FAILED'
        format: 'PDF' | 'XLSX' | null
        title: string
        fileName: string | null
        error: string | null
        expiresAt: string // ISO
      } | null
    }>
  }
}
```

Follow-up (`POST …/kit/conversations/:id/messages/stream`):

```ts
{
  status: 'complete'
  message: {
    id: string
    role: 'ASSISTANT'
    content: string
    createdAt: string
    document?: { /* same as above */ } | null
  }
}
```

Chat replies have no `document`. Concatenated `delta.text` equals `message.content` / the last assistant `content`.

Kit home cards keep the existing fact/commentary split (`message` + `flavor` on `GET /api/v1/kit/events`). This stream does not carry those fields and does not merge them.

## Example success stream body

`POST /api/v1/kit/conversations/stream` with `{ "content": "How do I record a partial payment?" }`:

```
event: started
data: {"status":"started","mode":"chat"}

event: delta
data: {"text":"Partial payments "}

event: delta
data: {"text":"go on the bill itself. "}

event: delta
data: {"text":"Open the bill and record what came in."}

event: done
data: {"status":"complete","conversation":{"id":"3c2d1b0a-9f8e-7d6c-5b4a-3210fedcba98","title":"How do I record a partial payment?","updatedAt":"2026-09-19T19:12:03.104Z","messages":[{"id":"11111111-1111-1111-1111-111111111111","role":"USER","content":"How do I record a partial payment?","createdAt":"2026-09-19T19:12:03.080Z"},{"id":"22222222-2222-2222-2222-222222222222","role":"ASSISTANT","content":"Partial payments go on the bill itself. Open the bill and record what came in.","createdAt":"2026-09-19T19:12:03.095Z"}]}}

```

A `/document` (or natural export) success stream is `started` with `mode: "document"` then `done` with `document.status: "PENDING"` and no `delta` events.

## CORS and credentials

- Browser `EventSource` cannot `POST` and cannot send `Authorization`. Use `fetch` (or Angular `HttpClient`) with `duplex` streaming / a `ReadableStream` body reader. Parse `event:` / `data:` lines yourself.
- `credentials: 'include'` when using the session cookie. Production cookies are `SameSite=None; Secure` so they are sent cross-origin only when credentials are included and the API `Access-Control-Allow-Origin` is a concrete origin (never `*`).
- Allowed request headers: `Content-Type`, `Authorization`, `expo-origin`, `Idempotency-Key`. `Accept: text/event-stream` is optional; the server always speaks SSE on these two routes.
- Origin must be in `CORS_ALLOWED_ORIGINS`. In development, `http://localhost:<any>` and `http://127.0.0.1:<any>` are also allowed.
- Do not buffer the response as one JSON blob. Read incrementally. The server sends `Cache-Control: no-cache, no-transform`, `Connection: keep-alive`, and `X-Accel-Buffering: no`. If a proxy still holds the body until the model finishes, the UI will not paint deltas — that is a proxy setting, not a missing event.
- A mid-stream `event: error` is not an HTTP 5xx. Treat `data.message` as the user-facing failure.
