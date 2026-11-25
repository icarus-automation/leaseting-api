import type { KitChatMessageResponse, KitConversationDetail } from './kit-chat.service';

export type KitAskMode = 'chat' | 'document';

export type KitStreamStarted = {
  status: 'started';
  mode: KitAskMode;
  conversationId?: string;
};

export type KitStreamDelta = {
  text: string;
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
  | { event: 'done'; data: KitStreamDone }
  | { event: 'error'; data: KitStreamError };

export type KitStreamEmit = (event: KitStreamEvent) => void;
