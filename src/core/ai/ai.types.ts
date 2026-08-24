/**
 * What a model call is for.
 *
 * Every call names its role, and the role decides three things independently:
 * which model runs it, how many tokens it may spend, and how its cost is
 * attributed. Routing is a cheap high-volume decision and document writing is
 * a slow expensive one — tying them to the same model, as a single
 * provider-shaped service does, means one of the two is always mispriced.
 *
 * `filter` is the newest and the most latency-sensitive: it sits under a
 * search box a manager types into all day, behind a keyword pass that already
 * answers the common shapes for nothing. What reaches the model is the long
 * tail, and the person is watching the grid while it runs.
 */
export type AiRole = 'router' | 'chat' | 'document' | 'flavor' | 'filter';

export const AI_ROLES: readonly AiRole[] = ['router', 'chat', 'document', 'flavor', 'filter'];

/** One turn of a conversation, in the only two roles Kit's transcript holds. */
export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

/** How a call ended, as recorded against the organization that paid for it. */
export type AiOutcome =
  /** A reply that parsed and validated. */
  | 'ok'
  /** The model answered, but not in the shape the caller required. */
  | 'invalid'
  /** Ran out of time before the provider answered. */
  | 'timeout'
  /** Network failure, or the provider rejected or errored on the request. */
  | 'error';
