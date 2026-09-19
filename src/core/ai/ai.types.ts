export type AiRole = 'router' | 'chat' | 'document' | 'flavor' | 'filter';

export const AI_ROLES: readonly AiRole[] = ['router', 'chat', 'document', 'flavor', 'filter'];

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export type AiOutcome =
  | 'ok'
  | 'invalid'
  | 'timeout'
  | 'error';
