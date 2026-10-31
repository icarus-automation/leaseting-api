import { KitChatRole, KitDocumentFormat, KitDocumentStatus } from '@prisma/client';

import type { AiService } from '../../../core/ai/ai.service';
import type { PrismaService } from '../../../core/database/prisma.service';
import { runInTenantTransaction } from '../../../core/database/tenant-context';
import type { TenantPrismaService } from '../../../core/database/tenant-prisma.service';
import type { DataPlan } from '../data/data-plan';
import type { KitDataService } from '../data/kit-data.service';
import type { KitDocumentService } from '../documents/kit-document.service';
import { KitChatService } from './kit-chat.service';
import type { KitStreamEvent } from './kit-chat-stream';
import { propertyScopeServiceFor } from '../../../core/auth/property-scope.fixture';

jest.mock('../../../core/database/tenant-context', () => ({
  runInTenantTransaction: jest.fn(),
}));

const runInTenantTransactionMock = jest.mocked(runInTenantTransaction);

const NOW = new Date('2026-09-19T08:00:00.000Z');
const EXPIRES_AT = new Date('2026-09-19T09:00:00.000Z');
const AUTHOR = { id: 'user-1', name: 'Pat Manager' };

const EXPORT_PLAN: DataPlan = {
  topic: 'in_scope',
  shape: 'list',
  dataset: 'unpaid_bills',
  params: {},
};

function build() {
  const conversation = { id: 'conversation-1', title: 'Ask', updatedAt: NOW };
  const userMessage = {
    id: 'message-user',
    role: KitChatRole.USER,
    content: 'Question',
    createdAt: NOW,
  };
  const assistantMessage = {
    id: 'message-assistant',
    role: KitChatRole.ASSISTANT,
    content: '',
    createdAt: NOW,
  };
  const document = {
    id: 'document-1',
    status: KitDocumentStatus.PENDING,
    format: null,
    title: 'Export unpaid tenants to Excel',
    fileName: null,
    error: null,
    expiresAt: EXPIRES_AT,
  };
  const savedMessages: { role: KitChatRole; content: string }[] = [];

  const tx = {
    kitConversation: {
      create: jest.fn().mockResolvedValue(conversation),
      update: jest.fn().mockResolvedValue(conversation),
    },
    kitMessage: {
      create: jest.fn().mockResolvedValue(assistantMessage),
      createMany: jest.fn((input: { data: { role: KitChatRole; content: string }[] }) => {
        savedMessages.push(...input.data);
        return Promise.resolve({ count: input.data.length });
      }),
      findMany: jest.fn().mockResolvedValue([userMessage, assistantMessage]),
    },
  };

  const tenantPrisma = {
    organizationId: 'organization-1',
    client: {
      kitConversation: {
        findFirst: jest.fn().mockResolvedValue({ messages: [] }),
        deleteMany: jest.fn(),
      },
      kitMessage: {
        findMany: jest
          .fn()
          .mockResolvedValue([userMessage, { ...assistantMessage, document }]),
      },
    },
  };

  const ai = {
    text: jest.fn().mockResolvedValue('Ordinary answer'),
    streamText: jest.fn().mockImplementation((_request, onDelta: (text: string) => void) => {
      onDelta('Ordinary ');
      onDelta('answer');
      return Promise.resolve('Ordinary answer');
    }),
  };
  const documents = {
    createPendingDocument: jest.fn().mockResolvedValue(document),
    generateDocument: jest.fn().mockResolvedValue(undefined),
  };
  const data = {
    plan: jest.fn(),
    read: jest.fn(),
  };

  runInTenantTransactionMock.mockImplementation((_prisma, _organizationId, work) =>
    work(tx as never),
  );

  const service = new KitChatService(
    tenantPrisma as unknown as TenantPrismaService,
    {} as PrismaService,
    ai as unknown as AiService,
    documents as unknown as KitDocumentService,
    data as unknown as KitDataService,
    propertyScopeServiceFor(),
  );

  return { service, tx, ai, data, documents, document, savedMessages };
}

beforeEach(() => jest.clearAllMocks());

describe('KitChatService document routing', () => {
  it('starts the document path for a natural Excel export request', async () => {
    const { service, data, documents, document } = build();
    data.plan.mockResolvedValue({ ok: true, plan: EXPORT_PLAN });

    const conversation = await service.startConversation(
      AUTHOR,
      'Export unpaid tenants to Excel',
    );

    expect(conversation.messages.at(-1)?.document).toEqual(document);
    expect(documents.generateDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        instruction: 'Export unpaid tenants to Excel',
        explicitFormat: KitDocumentFormat.XLSX,
        plan: EXPORT_PLAN,
      }),
    );
    expect(data.read).not.toHaveBeenCalled();
  });

  it('routes a natural document request inside an existing conversation', async () => {
    const { service, data, documents, document } = build();
    data.plan.mockResolvedValue({ ok: true, plan: EXPORT_PLAN });

    const reply = await service.sendMessage(
      'conversation-1',
      AUTHOR,
      'Export unpaid tenants to Excel',
    );

    expect(reply.document).toEqual(document);
    expect(documents.generateDocument).toHaveBeenCalledWith(
      expect.objectContaining({ plan: EXPORT_PLAN }),
    );
  });

  it('keeps /document as a shortcut that forces document mode', async () => {
    const { service, data, documents, document } = build();

    const conversation = await service.startConversation(
      AUTHOR,
      '/document Export unpaid tenants to Excel',
    );

    expect(conversation.messages.at(-1)?.document).toEqual(document);
    expect(data.plan).not.toHaveBeenCalled();
    expect(documents.generateDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        instruction: 'Export unpaid tenants to Excel',
        explicitFormat: KitDocumentFormat.XLSX,
      }),
    );
  });

  it('keeps an ordinary question in chat mode', async () => {
    const { service, tx, ai, data, documents } = build();
    const chatPlan: DataPlan = {
      topic: 'in_scope',
      shape: null,
      dataset: null,
      params: null,
    };
    data.plan.mockResolvedValue({ ok: true, plan: chatPlan });
    data.read.mockResolvedValue({ kind: 'no_records_needed', shape: null });
    tx.kitMessage.findMany.mockResolvedValue([
      {
        id: 'message-user',
        role: KitChatRole.USER,
        content: 'How do I record a partial payment?',
        createdAt: NOW,
      },
      {
        id: 'message-assistant',
        role: KitChatRole.ASSISTANT,
        content: 'Hey, Pat.\n\nOrdinary answer',
        createdAt: NOW,
      },
    ]);

    const conversation = await service.startConversation(
      AUTHOR,
      'How do I record a partial payment?',
    );

    expect(conversation.messages.at(-1)).toMatchObject({
      content: 'Hey, Pat.\n\nOrdinary answer',
    });
    expect(conversation.messages.at(-1)).not.toHaveProperty('document');
    expect(ai.text).toHaveBeenCalled();
    expect(data.read).toHaveBeenCalledWith(expect.objectContaining({ plan: chatPlan }));
    expect(documents.createPendingDocument).not.toHaveBeenCalled();
    expect(documents.generateDocument).not.toHaveBeenCalled();
  });

  it('answers identity questions directly and keeps the opening greeting', async () => {
    const { service, ai, data, savedMessages } = build();

    await service.startConversation(AUTHOR, 'Who created you?');

    expect(data.plan).not.toHaveBeenCalled();
    expect(ai.text).not.toHaveBeenCalled();
    const savedAssistant = savedMessages.find(
      (message) => message.role === KitChatRole.ASSISTANT,
    );
    expect(savedAssistant?.content).toMatch(/^Hey, Pat\.\n\n.*Icarus\.Automation/s);
  });
});

describe('KitChatService reply streaming', () => {
  it('streams incremental assistant text for a new conversation', async () => {
    const { service, tx, ai, data, documents } = build();
    const chatPlan: DataPlan = {
      topic: 'in_scope',
      shape: null,
      dataset: null,
      params: null,
    };
    data.plan.mockResolvedValue({ ok: true, plan: chatPlan });
    data.read.mockResolvedValue({ kind: 'no_records_needed', shape: null });
    tx.kitMessage.findMany.mockResolvedValue([
      {
        id: 'message-user',
        role: KitChatRole.USER,
        content: 'How do I record a partial payment?',
        createdAt: NOW,
      },
      {
        id: 'message-assistant',
        role: KitChatRole.ASSISTANT,
        content: 'Hey, Pat.\n\nOrdinary answer',
        createdAt: NOW,
      },
    ]);

    const events: KitStreamEvent[] = [];
    await service.startConversationStream(
      AUTHOR,
      'How do I record a partial payment?',
      (event) => events.push(event),
    );

    expect(events.slice(0, 3)).toEqual([
      { event: 'started', data: { status: 'started', mode: 'chat' } },
      { event: 'delta', data: { text: 'Hey, Pat.\n\n' } },
      { event: 'delta', data: { text: 'Ordinary ' } },
    ]);
    expect(events[3]).toEqual({ event: 'delta', data: { text: 'answer' } });
    const done = events.at(-1);
    if (done?.event !== 'done') throw new Error('expected a done event');
    expect(done.data.conversation?.id).toBe('conversation-1');
    expect(
      done.data.conversation?.messages.some(
        (message) => message.content === 'Hey, Pat.\n\nOrdinary answer',
      ),
    ).toBe(true);
    expect(ai.streamText).toHaveBeenCalled();
    expect(ai.text).not.toHaveBeenCalled();
    expect(documents.generateDocument).not.toHaveBeenCalled();
  });

  it('streams incremental assistant text inside an existing conversation', async () => {
    const { service, ai, data } = build();
    data.plan.mockResolvedValue({
      ok: true,
      plan: { topic: 'in_scope', shape: null, dataset: null, params: null },
    });
    data.read.mockResolvedValue({ kind: 'no_records_needed', shape: null });

    const events: KitStreamEvent[] = [];
    await service.sendMessageStream(
      'conversation-1',
      AUTHOR,
      'How do I record a partial payment?',
      (event) => events.push(event),
    );

    expect(events[0]).toEqual({
      event: 'started',
      data: { status: 'started', mode: 'chat', conversationId: 'conversation-1' },
    });
    expect(events).toContainEqual({ event: 'delta', data: { text: 'Ordinary ' } });
    expect(events).not.toContainEqual({ event: 'delta', data: { text: 'Hey, Pat.\n\n' } });
    const done = events.at(-1);
    if (done?.event !== 'done') throw new Error('expected a done event');
    expect(done.data.message?.role).toBe(KitChatRole.ASSISTANT);
    expect(ai.streamText).toHaveBeenCalled();
  });

  it('does not persist a chat reply when the client disconnects mid-stream', async () => {
    const { service, tx, ai, data } = build();
    data.plan.mockResolvedValue({
      ok: true,
      plan: { topic: 'in_scope', shape: null, dataset: null, params: null },
    });
    data.read.mockResolvedValue({ kind: 'no_records_needed', shape: null });
    const abort = new AbortController();
    ai.streamText.mockImplementation((_request, onDelta: (text: string) => void) => {
      onDelta('Partial ');
      abort.abort();
      return Promise.resolve('Partial answer');
    });

    await service.startConversationStream(
      AUTHOR,
      'How do I record a partial payment?',
      () => undefined,
      abort.signal,
    );

    expect(tx.kitMessage.createMany).not.toHaveBeenCalled();
  });

  it('keeps /document on the pending-document path with no text deltas', async () => {
    const { service, ai, data, documents, document } = build();
    const events: KitStreamEvent[] = [];

    await service.startConversationStream(
      AUTHOR,
      '/document Export unpaid tenants to Excel',
      (event) => events.push(event),
    );

    expect(events[0]).toEqual({ event: 'started', data: { status: 'started', mode: 'document' } });
    expect(events.some((event) => (event as { event: string }).event === 'delta')).toBe(false);
    const done = events.at(-1);
    if (done?.event !== 'done') throw new Error('expected a done event');
    expect(
      done.data.conversation?.messages.some(
        (message) => message.document?.id === document.id,
      ),
    ).toBe(true);
    expect(data.plan).not.toHaveBeenCalled();
    expect(ai.streamText).not.toHaveBeenCalled();
    expect(documents.generateDocument).toHaveBeenCalled();
  });

  it('keeps a natural Excel export on the document path when streamed', async () => {
    const { service, ai, data, documents } = build();
    data.plan.mockResolvedValue({ ok: true, plan: EXPORT_PLAN });

    const events: KitStreamEvent[] = [];
    await service.sendMessageStream(
      'conversation-1',
      AUTHOR,
      'Export unpaid tenants to Excel',
      (event) => events.push(event),
    );

    expect(events[0]).toEqual({
      event: 'started',
      data: { status: 'started', mode: 'document', conversationId: 'conversation-1' },
    });
    expect(ai.streamText).not.toHaveBeenCalled();
    expect(documents.generateDocument).toHaveBeenCalledWith(
      expect.objectContaining({ plan: EXPORT_PLAN }),
    );
  });
});
