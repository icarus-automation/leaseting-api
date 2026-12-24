import { KitChatRole } from '@prisma/client';

import { KitChatController } from './kit-chat.controller';
import type { KitStreamEvent } from './kit-chat-stream';

// pdfmake's fonts load as ES modules, which Jest cannot require; the controller never renders one.
jest.mock('../documents/pdf-renderer.util', () => ({ renderPdf: jest.fn() }));

/** The parts of an Express response the SSE transport touches. */
interface FakeSseResponse {
  headersSent: boolean;
  writableEnded: boolean;
  status(code: number): FakeSseResponse;
  setHeader(): FakeSseResponse;
  flushHeaders(): void;
  write(chunk: string): boolean;
  end(): void;
  getHeader(): string | undefined;
}

function mockResponse() {
  const chunks: string[] = [];
  const response: FakeSseResponse = {
    headersSent: false,
    writableEnded: false,
    status() {
      return response;
    },
    setHeader() {
      return response;
    },
    flushHeaders() {
      response.headersSent = true;
    },
    write(chunk) {
      response.headersSent = true;
      chunks.push(chunk);
      return true;
    },
    end() {
      response.writableEnded = true;
    },
    getHeader() {
      return response.headersSent ? 'text/event-stream; charset=utf-8' : undefined;
    },
  };
  return { response, chunks };
}

const SESSION = { user: { id: 'user-1', name: 'Pat Reyes' } };
const REQUEST = { on: jest.fn() };
const ACCESS = { resolve: () => Promise.resolve({ permissions: ['kit:use', 'properties:view'] }) };

describe('KitChatController streaming transport', () => {
  it('writes incremental SSE events and skips the JSON envelope', async () => {
    const kitChat = {
      startConversationStream: jest.fn(
        (_author: unknown, _content: unknown, emit: (event: KitStreamEvent) => void): Promise<void> => {
          emit({ event: 'started', data: { status: 'started', mode: 'chat' } });
          emit({ event: 'delta', data: { text: 'Partial payments ' } });
          emit({ event: 'delta', data: { text: 'go on the bill itself.' } });
          emit({
            event: 'done',
            data: {
              status: 'complete',
              conversation: {
                id: 'conversation-1',
                title: 'How do I record a partial payment?',
                updatedAt: new Date('2026-09-19T19:12:03.104Z'),
                messages: [
                  {
                    id: 'message-user',
                    role: KitChatRole.USER,
                    content: 'How do I record a partial payment?',
                    sources: [],
                    entities: [],
                    actionProposals: [],
                    createdAt: new Date('2026-09-19T19:12:03.080Z'),
                  },
                  {
                    id: 'message-assistant',
                    role: KitChatRole.ASSISTANT,
                    content: 'Partial payments go on the bill itself.',
                    sources: [],
                    entities: [],
                    actionProposals: [],
                    createdAt: new Date('2026-09-19T19:12:03.095Z'),
                  },
                ],
              },
            },
          });
          return Promise.resolve();
        },
      ),
    };

    const controller = new KitChatController(kitChat as never, ACCESS as never);
    const { response, chunks } = mockResponse();

    await controller.startConversationStream(
      { content: 'How do I record a partial payment?' },
      SESSION as never,
      REQUEST as never,
      response as never,
    );

    const body = chunks.join('');
    expect(body).toContain('event: started\ndata: {"status":"started","mode":"chat"}\n\n');
    expect(body).toContain('event: delta\ndata: {"text":"Partial payments "}\n\n');
    expect(body).toContain('event: delta\ndata: {"text":"go on the bill itself."}\n\n');
    expect(body).toContain('"status":"complete"');
    expect(body).not.toContain('"message":"Success"');
    expect(response.writableEnded).toBe(true);
    expect(kitChat.startConversationStream).toHaveBeenCalledWith(
      // The asker's permissions travel with them: they decide which app pages Kit may link.
      { id: 'user-1', name: 'Pat Reyes', permissions: ['kit:use', 'properties:view'] },
      { content: 'How do I record a partial payment?' },
      expect.any(Function),
      expect.any(AbortSignal),
    );
  });

  it('does not open SSE when planning fails before the first event', async () => {
    const kitChat = {
      sendMessageStream: jest.fn().mockRejectedValue(Object.assign(new Error('not found'), { status: 404 })),
    };
    const controller = new KitChatController(kitChat as never, ACCESS as never);
    const { response, chunks } = mockResponse();

    await expect(
      controller.sendMessageStream(
        '3c2d1b0a-9f8e-7d6c-5b4a-3210fedcba98',
        { content: 'How do I record a partial payment?' },
        SESSION as never,
        REQUEST as never,
        response as never,
      ),
    ).rejects.toBeDefined();

    expect(chunks).toEqual([]);
    expect(response.headersSent).toBe(false);
  });
});
