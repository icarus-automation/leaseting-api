import type { KitChatMessageResponse, KitConversationDetail } from './kit-chat.service';

export type KitAskMode = 'chat' | 'document';

export type KitStreamStarted = {
  status: 'started';
  mode: KitAskMode;
  conversationId?: string;
};

export type KitStreamDelta = {
  text: string;
  /**
   * Set on the greeting a new conversation opens with. It is not the answer
   * yet, so the client keeps showing Kit at work until real text arrives.
   */
  opening?: true;
};

export type KitStatusPhase = 'thinking' | 'tool' | 'writing';

/**
 * What Kit is doing while a chat turn runs, in words for the user, like
 * "Looking up Patrick Toledo…". Never a tool name or an id. Clients that do
 * not know the event skip it.
 */
export type KitStreamStatus = {
  phase: KitStatusPhase;
  label: string;
};

export type KitStreamDone = {
  status: 'complete';
  conversation?: KitConversationDetail;
  /** The first reply of this turn, for clients that read one. */
  message?: KitChatMessageResponse;
  /** Every reply of this turn: a letter to several tenants answers with one file each. */
  messages?: KitChatMessageResponse[];
};

export type KitStreamError = {
  status: 'error';
  message: string;
};

export type KitStreamEvent =
  | { event: 'started'; data: KitStreamStarted }
  | { event: 'delta'; data: KitStreamDelta }
  | { event: 'status'; data: KitStreamStatus }
  | { event: 'done'; data: KitStreamDone }
  | { event: 'error'; data: KitStreamError };

export type KitStreamEmit = (event: KitStreamEvent) => void;
