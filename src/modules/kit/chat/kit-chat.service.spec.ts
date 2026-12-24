import { ForbiddenException } from '@nestjs/common';
import { BillType, KitActionStatus, KitActionType, KitChatRole, KitDocumentFormat, KitDocumentStatus } from '@prisma/client';

import type { AiLoopStatus, AiService } from '../../../core/ai/ai.service';
import type { PrismaService } from '../../../core/database/prisma.service';
import { runInTenantTransaction } from '../../../core/database/tenant-context';
import type { TenantPrismaService } from '../../../core/database/tenant-prisma.service';
import type { DataPlan } from '../data/data-plan';
import type { KitDataService } from '../data/kit-data.service';
import type { KitDocumentService } from '../documents/kit-document.service';
import type { KitDocsService } from '../docs/kit-docs.service';
import type { KitResidentsService } from '../residents/kit-residents.service';
import type { KitBillDraftService } from '../actions/bill-draft.service';
import type { BillProposal } from '../actions/bill-proposal';
import { BILLS_MANAGE_DENIED, type StoredProposal } from '../actions/kit-action-proposal';
import type { KitResident } from '../residents/resident-lookup';
import { mentionsAsText, writeMention } from '../residents/resident-mention.util';
import type { ResidentTarget, ResidentTargetRequest } from '../data/kit-data.service';
import {
  type KitChatAuthor,
  type KitChatMessageResponse,
  KitChatService,
  type KitConversationDetail,
} from './kit-chat.service';
import type { KitMessageDTO } from './kit-chat.dto';
import { unavailableReply } from './kit-known-ask';
import { KIT_MAX_STEPS } from './kit-tools';
import type { KitStreamDone, KitStreamEmit, KitStreamEvent } from './kit-chat-stream';
import { propertyScopeServiceFor } from '../../../core/auth/property-scope.fixture';
import { PropertyScope } from '../../../core/auth/property-scope';
import { fixtureResult, fixtureRow } from '../data/dataset-fixture';
import { withEntities } from '../data/kit-entity';
import type { Permission } from '../../../core/auth/permissions';
import { DOCS_BASE, UTILITY_BILLS_MD } from '../docs/docs-fixture';
import { type DocsSection, parseArticle } from '../docs/docs-library.util';

// pdfmake's fonts load as ES modules, which Jest cannot require; no test here renders a PDF.
jest.mock('../documents/pdf-renderer.util', () => ({ renderPdf: jest.fn() }));

jest.mock('../../../core/database/tenant-context', () => ({
  runInTenantTransaction: jest.fn(),
}));

const runInTenantTransactionMock = jest.mocked(runInTenantTransaction);

const NOW = new Date('2026-09-19T08:00:00.000Z');
const EXPIRES_AT = new Date('2026-09-19T09:00:00.000Z');
const AUTHOR = { id: 'user-1', name: 'Pat Reyes' };

const EXPORT_PLAN: DataPlan = {
  topic: 'in_scope',
  shape: 'list',
  dataset: 'unpaid_bills',
  params: {},
};

interface LoopTool {
  execute: (input: unknown, options: unknown) => Promise<string>;
}

/** What the chat service hands the tool loop. */
interface LoopRequest {
  role: string;
  system: string;
  instructions: () => string;
  messages: { role: string; content: string }[];
  tools: Record<string, LoopTool>;
  maxSteps: number;
  maxOutputTokens?: number;
  timeoutMs: number;
  stopWhen: (state: { steps: unknown[] }) => boolean;
  describe: () => string;
  abortSignal?: AbortSignal;
  onStatus?: (status: AiLoopStatus) => void;
}

interface ToolCall {
  tool: string;
  input: Record<string, unknown>;
}

/**
 * Kit's turn as the model would run it: these tool calls, in order, then this
 * reply streamed in these pieces. A read that fails ends the loop early, as
 * the real stop condition does. Returns what each tool gave back.
 */
function kitAnswers(ai: { streamToolLoop: jest.Mock }, reply: string | string[], calls: ToolCall[] = []): string[] {
  const results: string[] = [];
  ai.streamToolLoop.mockImplementation(async (request: LoopRequest, onDelta: (text: string) => void) => {
    for (const call of calls) {
      results.push(await request.tools[call.tool].execute(call.input, { toolCallId: call.tool, messages: [] }));
      if (request.stopWhen({ steps: [] })) return { text: '', stoppedEarly: true };
    }
    const pieces = Array.isArray(reply) ? reply : [reply];
    for (const piece of pieces) onDelta(piece);
    return { text: pieces.join(''), stoppedEarly: false };
  });
  return results;
}

function loopRequest(ai: { streamToolLoop: jest.Mock }): LoopRequest {
  const calls = ai.streamToolLoop.mock.calls as [LoopRequest][];
  const request = calls.at(-1)?.[0];
  if (!request) throw new Error('the tool loop did not run');
  return request;
}

/** The system prompt as the last step saw it, after the tools ran. */
function systemOf(ai: { streamToolLoop: jest.Mock }): string {
  return loopRequest(ai).instructions();
}

/** Runs a streamed turn and returns its `done` event. A stream that ends without one fails the test. */
async function streamDone(run: (emit: KitStreamEmit) => Promise<void>): Promise<KitStreamDone> {
  const events: KitStreamEvent[] = [];
  await run((event) => events.push(event));
  const done = events.find((event) => event.event === 'done');
  if (done?.event !== 'done') throw new Error('the stream ended without a done event');
  return done.data;
}

/** Starts a conversation through the stream, as the web client does: the conversation `done` carries. */
async function startTurn(
  service: KitChatService,
  author: KitChatAuthor,
  body: KitMessageDTO,
): Promise<KitConversationDetail> {
  const { conversation } = await streamDone((emit) => service.startConversationStream(author, body, emit));
  if (!conversation) throw new Error('the done event carried no conversation');
  return conversation;
}

/** Sends a message through the stream, as the web client does: the first reply `done` carries. */
async function sendTurn(
  service: KitChatService,
  conversationId: string,
  author: KitChatAuthor,
  body: KitMessageDTO,
): Promise<KitChatMessageResponse> {
  const { message } = await streamDone((emit) => service.sendMessageStream(conversationId, author, body, emit));
  if (!message) throw new Error('the done event carried no message');
  return message;
}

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
  let created = 0;
  let documentCount = 0;

  const tx = {
    kitConversation: {
      create: jest.fn().mockResolvedValue(conversation),
      update: jest.fn().mockResolvedValue(conversation),
    },
    kitMessage: {
      create: jest.fn(() => {
        created += 1;
        const id = created === 1 ? assistantMessage.id : `message-assistant-${created}`;
        return Promise.resolve({ ...assistantMessage, id });
      }),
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
        findFirst: jest.fn().mockResolvedValue({ messages: [], _count: { messages: 0 } }),
        deleteMany: jest.fn(),
      },
      kitMessage: {
        findMany: jest
          .fn()
          .mockResolvedValue([userMessage, { ...assistantMessage, document }]),
      },
    },
  };

  const ai = { streamToolLoop: jest.fn() };
  kitAnswers(ai, ['Ordinary ', 'answer']);
  const documents = {
    createPendingDocument: jest.fn(() => {
      documentCount += 1;
      return Promise.resolve(documentCount === 1 ? document : { ...document, id: `document-${documentCount}` });
    }),
    generateDocument: jest.fn().mockResolvedValue(undefined),
    getDocumentSource: jest.fn(),
  };
  const data = {
    plan: jest.fn().mockResolvedValue({ ok: false, reason: 'router not configured' }),
    read: jest.fn(),
    find: jest.fn(),
    unitHistory: jest.fn(),
    targetResidents: jest.fn(
      (_plan: DataPlan, request: ResidentTargetRequest): Promise<ResidentTarget> =>
        Promise.resolve({ kind: 'residents', residents: [...(request.residents ?? [])] }),
    ),
  };
  const residents = {
    prepareAsk: jest.fn((content: string) =>
      Promise.resolve({ content, text: mentionsAsText(content), residents: [] as KitResident[] }),
    ),
  };

  const docs = {
    sectionsFor: jest.fn().mockResolvedValue([]),
  };
  const billDrafts = { draftBill: jest.fn() };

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
    residents as unknown as KitResidentsService,
    docs as unknown as KitDocsService,
    billDrafts as unknown as KitBillDraftService,
  );

  return { service, tx, ai, data, docs, documents, document, savedMessages, residents, tenantPrisma, billDrafts };
}

beforeEach(() => jest.clearAllMocks());

describe('KitChatService document routing', () => {
  it('writes a notice in chat, without routing it as a file', async () => {
    const { service, data, ai, documents } = build();

    await startTurn(service, AUTHOR, { content: 'Write a notice to tenants about water interruption' });

    expect(data.plan).not.toHaveBeenCalled();
    expect(ai.streamToolLoop).toHaveBeenCalledTimes(1);
    expect(documents.createPendingDocument).not.toHaveBeenCalled();
  });

  it('creates a PDF when the user asks to convert the previous draft', async () => {
    const { service, data, documents, tenantPrisma } = build();
    const draft = 'Dear tenants, please prepare for a water interruption.';
    tenantPrisma.client.kitConversation.findFirst.mockResolvedValue({
      _count: { messages: 0 },
      messages: [{ role: KitChatRole.ASSISTANT, content: draft }],
    });
    data.plan.mockResolvedValue({ ok: true, plan: { topic: 'in_scope', shape: null } });

    await sendTurn(service, 'conversation-1', AUTHOR, { content: 'Make that a PDF' });

    expect(documents.generateDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        explicitFormat: KitDocumentFormat.PDF,
        history: [{ role: 'assistant', content: draft }],
      }),
    );
  });

  it('denies a parking PDF before starting document generation without parking view', async () => {
    const { service, data, documents, savedMessages } = build();
    data.plan.mockResolvedValue({ ok: true, plan: { topic: 'in_scope', shape: 'list', dataset: 'parking_sessions' } });

    await startTurn(
      service,
      { ...AUTHOR, permissions: ['kit:use'] },
      { content: 'Make a PDF of parking stays today' },
    );

    expect(savedMessages.at(-1)?.content).toContain("You don't have access to parking data.");
    expect(documents.createPendingDocument).not.toHaveBeenCalled();
  });

  it('starts the document path for a natural Excel export request', async () => {
    const { service, ai, data, documents, document } = build();
    data.plan.mockResolvedValue({ ok: true, plan: EXPORT_PLAN });

    const conversation = await startTurn(
      service,
      AUTHOR,
      { content: 'Export unpaid tenants to Excel' },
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
    expect(ai.streamToolLoop).not.toHaveBeenCalled();
  });

  it('routes a natural document request inside an existing conversation', async () => {
    const { service, data, documents, document } = build();
    data.plan.mockResolvedValue({ ok: true, plan: EXPORT_PLAN });

    const reply = await sendTurn(
      service,
      'conversation-1',
      AUTHOR,
      { content: 'Export unpaid tenants to Excel' },
    );

    expect(reply.document).toEqual(document);
    expect(documents.generateDocument).toHaveBeenCalledWith(
      expect.objectContaining({ plan: EXPORT_PLAN }),
    );
  });

  it('keeps /document as a shortcut that forces document mode', async () => {
    const { service, data, documents, document } = build();

    const conversation = await startTurn(
      service,
      AUTHOR,
      { content: '/document Export unpaid tenants to Excel' },
    );

    expect(conversation.messages.at(-1)?.document).toEqual(document);
    // Routed before the turn is saved, so the generator reuses the plan instead of routing again.
    expect(data.plan).toHaveBeenCalledWith(
      expect.objectContaining({ instruction: 'Export unpaid tenants to Excel' }),
    );
    expect(documents.generateDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        instruction: 'Export unpaid tenants to Excel',
        explicitFormat: KitDocumentFormat.XLSX,
      }),
    );
  });

  it('answers an ordinary question with its tools, no output cap and the step limit', async () => {
    const { service, ai, data, documents } = build();

    const conversation = await startTurn(service, AUTHOR, { content: 'How do I record a partial payment?' });

    expect(conversation.messages.at(-1)).not.toHaveProperty('document');
    expect(data.plan).not.toHaveBeenCalled();
    const request = loopRequest(ai);
    expect(request).toMatchObject({ role: 'chat', maxSteps: KIT_MAX_STEPS, timeoutMs: 180_000 });
    expect(request).not.toHaveProperty('maxOutputTokens');
    expect(Object.keys(request.tools).sort()).toEqual([
      'find',
      'help_guides',
      'propose_bill',
      'read_records',
      'unit_history',
    ]);
    expect(request.messages).toEqual([{ role: 'user', content: 'How do I record a partial payment?' }]);
    expect(request.instructions()).toContain('LOOKING THINGS UP');
    expect(request.instructions()).toContain('The latest message is in English. Reply in English');
    expect(request.describe()).toBe('no tools');
    expect(documents.createPendingDocument).not.toHaveBeenCalled();
    expect(documents.generateDocument).not.toHaveBeenCalled();
  });

  it('answers in chat when a file request turns out to be about using the app, or the router fails', async () => {
    const { service, ai, data, documents } = build();
    data.plan.mockResolvedValueOnce({ ok: true, plan: { topic: 'app_help', shape: null, dataset: null, params: null } });

    await startTurn(service, AUTHOR, { content: 'How do I export bills to Excel?' });
    await startTurn(service, AUTHOR, { content: 'Export unpaid tenants to Excel' });

    expect(data.plan).toHaveBeenCalledTimes(2);
    expect(ai.streamToolLoop).toHaveBeenCalledTimes(2);
    expect(documents.createPendingDocument).not.toHaveBeenCalled();
  });

  it('gives the off-topic line for a file about something else, without a model call', async () => {
    const { service, ai, data, savedMessages } = build();
    data.plan.mockResolvedValue({ ok: true, plan: { topic: 'off_topic', shape: null, dataset: null, params: null } });

    await startTurn(service, AUTHOR, { content: 'Export my Spotify playlist to Excel' });

    expect(ai.streamToolLoop).not.toHaveBeenCalled();
    expect(savedMessages.at(-1)?.content).toContain("That isn't part of the property work I cover");
  });

  it('answers identity questions directly and keeps the opening greeting', async () => {
    const { service, ai, data, savedMessages } = build();

    await startTurn(service, AUTHOR, { content: 'Who created you?' });

    expect(data.plan).not.toHaveBeenCalled();
    expect(ai.streamToolLoop).not.toHaveBeenCalled();
    const savedAssistant = savedMessages.find(
      (message) => message.role === KitChatRole.ASSISTANT,
    );
    expect(savedAssistant?.content).toMatch(/^Hey, Pat\.\n\n.*Icarus\.Automation/s);
  });
});

describe('KitChatService reply streaming', () => {
  it('streams incremental assistant text for a new conversation', async () => {
    const { service, tx, ai, documents } = build();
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
      { content: 'How do I record a partial payment?' },
      (event) => events.push(event),
    );

    expect(events.slice(0, 3)).toEqual([
      { event: 'started', data: { status: 'started', mode: 'chat' } },
      // The greeting is marked, so the client keeps showing Kit at work until the answer starts.
      { event: 'delta', data: { text: 'Hey, Pat.\n\n', opening: true } },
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
    expect(ai.streamToolLoop).toHaveBeenCalled();
    expect(documents.generateDocument).not.toHaveBeenCalled();
  });

  it('streams what Kit is doing as plain-language status, never a tool name or an id', async () => {
    const { service, ai } = build();
    const leaseId = '7d0c1e7a-4f3b-4a52-9c1e-0b8a2f6d5e41';
    ai.streamToolLoop.mockImplementation((request: LoopRequest, onDelta: (text: string) => void) => {
      request.onStatus?.({ phase: 'thinking', step: 0 });
      request.onStatus?.({ phase: 'tool', toolName: 'find', input: { query: 'Patrick Toledo' } });
      request.onStatus?.({ phase: 'tool', toolName: 'unit_history', input: { unit: '102', leaseId } });
      request.onStatus?.({ phase: 'tool', toolName: 'read_records', input: { dataset: 'deposits', filters: { unit: '102' } } });
      request.onStatus?.({ phase: 'thinking', step: 1 });
      request.onStatus?.({ phase: 'writing' });
      request.onStatus?.({ phase: 'writing' });
      onDelta('Held now: ₱4,500.00.');
      return Promise.resolve({ text: 'Held now: ₱4,500.00.', stoppedEarly: false });
    });

    const events: KitStreamEvent[] = [];
    await service.startConversationStream(AUTHOR, { content: 'Deposit for unit 102?' }, (event) => events.push(event));

    const statuses = events.flatMap((event) => (event.event === 'status' ? [event.data] : []));
    expect(statuses).toEqual([
      { phase: 'thinking', label: 'Thinking…' },
      { phase: 'tool', label: 'Looking up Patrick Toledo…' },
      { phase: 'tool', label: "Checking unit 102's lease history…" },
      { phase: 'tool', label: 'Checking deposits for unit 102…' },
      { phase: 'thinking', label: 'Going over what I found…' },
      { phase: 'writing', label: 'Writing the answer…' },
    ]);
    const wire = JSON.stringify(statuses);
    expect(wire).not.toMatch(/find|unit_history|read_records|deposits"|7d0c1e7a/);
    // Status comes before the answer it describes.
    expect(events.findIndex((event) => event.event === 'status')).toBeLessThan(
      events.findIndex((event) => event.event === 'delta' && !event.data.opening),
    );
  });

  it('streams incremental assistant text inside an existing conversation', async () => {
    const { service, ai } = build();

    const events: KitStreamEvent[] = [];
    await service.sendMessageStream(
      'conversation-1',
      AUTHOR,
      { content: 'How do I record a partial payment?' },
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
    expect(ai.streamToolLoop).toHaveBeenCalled();
  });

  it('does not persist a chat reply when the client disconnects mid-stream', async () => {
    const { service, tx, ai } = build();
    const abort = new AbortController();
    ai.streamToolLoop.mockImplementation((request: LoopRequest, onDelta: (text: string) => void) => {
      onDelta('Partial ');
      abort.abort();
      expect(request.abortSignal?.aborted).toBe(true);
      return Promise.resolve({ text: 'Partial answer', stoppedEarly: false });
    });

    await service.startConversationStream(
      AUTHOR,
      { content: 'How do I record a partial payment?' },
      () => undefined,
      abort.signal,
    );

    expect(tx.kitMessage.createMany).not.toHaveBeenCalled();
  });

  it('saves nothing when the loop fails because the client went away', async () => {
    const { service, tx, ai } = build();
    const abort = new AbortController();
    ai.streamToolLoop.mockImplementation(() => {
      abort.abort();
      return Promise.reject(new Error('aborted'));
    });

    await service.sendMessageStream('conversation-1', AUTHOR, { content: 'Who is in 101?' }, () => undefined, abort.signal);

    expect(tx.kitMessage.create).not.toHaveBeenCalled();
  });

  it('passes a model failure on when the client is still there', async () => {
    const { service, ai } = build();
    ai.streamToolLoop.mockRejectedValue(new Error('Kit is unavailable right now.'));

    await expect(
      service.sendMessageStream('conversation-1', AUTHOR, { content: 'Who is in 101?' }, () => undefined),
    ).rejects.toThrow('Kit is unavailable right now.');
  });

  it('keeps /document on the pending-document path with no text deltas', async () => {
    const { service, ai, documents, document } = build();
    const events: KitStreamEvent[] = [];

    await service.startConversationStream(
      AUTHOR,
      { content: '/document Export unpaid tenants to Excel' },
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
    expect(ai.streamToolLoop).not.toHaveBeenCalled();
    expect(documents.generateDocument).toHaveBeenCalled();
  });

  it('keeps a natural Excel export on the document path when streamed', async () => {
    const { service, ai, data, documents } = build();
    data.plan.mockResolvedValue({ ok: true, plan: EXPORT_PLAN });

    const events: KitStreamEvent[] = [];
    await service.sendMessageStream(
      'conversation-1',
      AUTHOR,
      { content: 'Export unpaid tenants to Excel' },
      (event) => events.push(event),
    );

    expect(events[0]).toEqual({
      event: 'started',
      data: { status: 'started', mode: 'document', conversationId: 'conversation-1' },
    });
    expect(ai.streamToolLoop).not.toHaveBeenCalled();
    expect(documents.generateDocument).toHaveBeenCalledWith(
      expect.objectContaining({ plan: EXPORT_PLAN }),
    );
  });
});

const BRICKSTONE_MARIA: KitResident = {
  id: '5f0e8a52-3c1d-4b7a-9e21-6d4c8b0f1a23',
  name: 'Maria Santos',
  unitNo: '102',
  propertyName: 'Brickstone Boarding House',
};
const LAKEVIEW_MARIA: KitResident = {
  id: 'c3a9d7e1-8b42-4f6c-a0d5-2e7b9c1f4a86',
  name: 'Maria Santos',
  unitNo: 'A1',
  propertyName: 'Lakeview Residences',
};
const ACE: KitResident = {
  id: '9d2b4f61-7e3a-4c85-b1f0-8a6e2d5c3b47',
  name: 'Ace Gabriel Pasiliao',
  unitNo: '106',
  propertyName: 'Brickstone Boarding House',
};

const LETTER_PLAN: DataPlan = {
  topic: 'in_scope',
  shape: 'letter',
  dataset: 'unpaid_bills',
  params: { search: 'Maria Santos' },
};

const flushPromises = () => new Promise((resolve) => setImmediate(resolve));

/** A message with these tenants picked, as the client sends it, and the check that passes it. */
function pickedAsk(
  built: ReturnType<typeof build>,
  text: (...mentions: string[]) => string,
  picked: KitResident[],
) {
  const content = text(...picked.map((resident) => writeMention(resident.name, resident.id)));
  built.residents.prepareAsk.mockResolvedValueOnce({ content, text: mentionsAsText(content), residents: picked });
  return { content, mentions: picked.map((resident) => resident.id) };
}

describe('KitChatService tenant mentions', () => {
  it('gives each picked tenant a late-payment notice of their own', async () => {
    const built = build();
    const { service, data, documents } = built;
    data.plan.mockResolvedValue({ ok: true, plan: LETTER_PLAN });
    const body = pickedAsk(
      built,
      (maria, ace) => `Create a notice of late payment for ${maria} and ${ace} as a PDF`,
      [LAKEVIEW_MARIA, ACE],
    );

    const events: KitStreamEvent[] = [];
    await service.sendMessageStream('conversation-1', AUTHOR, body, (event) => events.push(event));
    await flushPromises();

    expect(built.residents.prepareAsk).toHaveBeenCalledWith(body.content, body.mentions);
    expect(data.plan).toHaveBeenCalledWith(
      expect.objectContaining({
        instruction: 'Create a notice of late payment for Maria Santos and Ace Gabriel Pasiliao as a PDF',
        residents: [LAKEVIEW_MARIA, ACE],
      }),
    );

    const instructions = (documents.createPendingDocument.mock.calls as unknown as [unknown, { instruction: string }][]).map(
      ([, input]) => input.instruction,
    );
    expect(instructions).toEqual([
      `Create a notice of late payment for ${writeMention(LAKEVIEW_MARIA.name, LAKEVIEW_MARIA.id)} and Ace Gabriel Pasiliao as a PDF`,
      `Create a notice of late payment for Maria Santos and ${writeMention(ACE.name, ACE.id)} as a PDF`,
    ]);

    expect(documents.generateDocument).toHaveBeenCalledTimes(2);
    expect(documents.generateDocument).toHaveBeenCalledWith(
      expect.objectContaining({ residents: [LAKEVIEW_MARIA], perResident: true, plan: LETTER_PLAN }),
    );
    expect(documents.generateDocument).toHaveBeenCalledWith(
      expect.objectContaining({ residents: [ACE], perResident: true, plan: LETTER_PLAN }),
    );

    const done = events.at(-1);
    if (done?.event !== 'done') throw new Error('expected a done event');
    expect(done.data.messages?.map((message) => message.document?.id)).toEqual(['document-1', 'document-2']);
  });

  it('keeps one spreadsheet for a list about several picked tenants', async () => {
    const built = build();
    const { service, data, documents } = built;
    data.plan.mockResolvedValue({ ok: true, plan: { ...EXPORT_PLAN, dataset: 'payments' } });
    const body = pickedAsk(built, (maria, ace) => `Export payments from ${maria} and ${ace}`, [LAKEVIEW_MARIA, ACE]);

    await sendTurn(service, 'conversation-1', AUTHOR, body);
    await flushPromises();

    expect(documents.createPendingDocument).toHaveBeenCalledTimes(1);
    expect(documents.generateDocument).toHaveBeenCalledWith(
      expect.objectContaining({ residents: [LAKEVIEW_MARIA, ACE], perResident: false }),
    );
  });

  it('asks which one when a typed name fits two tenants, and builds nothing', async () => {
    const { service, data, documents, savedMessages } = build();
    data.plan.mockResolvedValue({ ok: true, plan: LETTER_PLAN });
    data.targetResidents.mockResolvedValueOnce({
      kind: 'ambiguous',
      search: 'Maria Santos',
      candidates: [BRICKSTONE_MARIA, LAKEVIEW_MARIA],
    });

    await startTurn(service, AUTHOR, { content: 'Create a PDF notice of late payment for Maria Santos' });

    const reply = savedMessages.find((message) => message.role === KitChatRole.ASSISTANT)?.content ?? '';
    expect(reply).toContain('2 tenants match “Maria Santos”');
    expect(reply).toContain('**Maria Santos**, Unit 102, Brickstone Boarding House');
    expect(reply).toContain('**Maria Santos**, Unit A1, Lakeview Residences');
    expect(reply).toContain('Which one do you mean?');
    expect(documents.createPendingDocument).not.toHaveBeenCalled();
    expect(documents.generateDocument).not.toHaveBeenCalled();
  });

  it('rejects a mention outside the asker’s scope before anything is read or saved', async () => {
    const { service, tx, ai, data, residents } = build();
    residents.prepareAsk.mockRejectedValueOnce(new ForbiddenException('out of scope'));

    await expect(
      sendTurn(service, 'conversation-1', AUTHOR, {
        content: `Notice for ${writeMention('Joy Mendoza', ACE.id)}`,
        mentions: [ACE.id],
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(data.plan).not.toHaveBeenCalled();
    expect(data.read).not.toHaveBeenCalled();
    expect(tx.kitMessage.create).not.toHaveBeenCalled();
    expect(ai.streamToolLoop).not.toHaveBeenCalled();
  });

  it('gives Kit the picked tenant’s id, name and unit, and the message as plain text', async () => {
    const built = build();
    const { service, ai, data } = built;
    data.read.mockResolvedValue({
      kind: 'records',
      result: fixtureResult([fixtureRow()]),
      shape: null,
      residents: [LAKEVIEW_MARIA],
    });
    kitAnswers(ai, 'Maria Santos is 42 days late.', [{ tool: 'read_records', input: { dataset: 'unpaid_bills' } }]);
    const body = pickedAsk(built, (maria) => `How late is ${maria} on rent?`, [LAKEVIEW_MARIA]);

    await sendTurn(service, 'conversation-1', AUTHOR, body);

    expect(data.read).toHaveBeenCalledWith(
      expect.objectContaining({
        residents: [LAKEVIEW_MARIA],
        plan: { topic: 'in_scope', shape: null, dataset: 'unpaid_bills', params: {} },
      }),
    );
    const request = loopRequest(ai);
    expect(request.instructions()).toContain(
      `- Maria Santos, Unit A1, Lakeview Residences (tenant id ${LAKEVIEW_MARIA.id})`,
    );
    expect(request.messages.at(-1)?.content).toBe('How late is Maria Santos on rent?');
  });

  it('reads earlier mentions as names for the model, and hands their ids on to settle a tie', async () => {
    const { service, ai, data, tenantPrisma } = build();
    tenantPrisma.client.kitConversation.findFirst.mockResolvedValue({
      _count: { messages: 0 },
      messages: [
        { role: KitChatRole.ASSISTANT, content: 'Here is the notice.' },
        {
          role: KitChatRole.USER,
          content: `Notice for ${writeMention(LAKEVIEW_MARIA.name, LAKEVIEW_MARIA.id)}`,
        },
      ],
    });
    data.read.mockResolvedValue({ kind: 'records', result: fixtureResult([]), shape: null, residents: [] });
    kitAnswers(ai, 'She owes nothing.', [
      { tool: 'read_records', input: { dataset: 'resident_account', tenant: 'Maria Santos' } },
    ]);

    await sendTurn(service, 'conversation-1', AUTHOR, { content: 'How much does Maria Santos owe?' });

    const history = [
      { role: 'user', content: 'Notice for Maria Santos' },
      { role: 'assistant', content: 'Here is the notice.' },
    ];
    expect(data.read).toHaveBeenCalledWith(
      expect.objectContaining({
        recentResidentIds: [LAKEVIEW_MARIA.id],
        history,
        plan: { topic: 'in_scope', shape: null, dataset: 'resident_account', params: { search: 'Maria Santos' } },
      }),
    );
    expect(loopRequest(ai).messages).toEqual([...history, { role: 'user', content: 'How much does Maria Santos owe?' }]);
  });

  it('checks a refined document’s tenants against the scope again, by id', async () => {
    const { service, documents, residents } = build();
    const instruction = `Create a notice of late payment for ${writeMention(LAKEVIEW_MARIA.name, LAKEVIEW_MARIA.id)}`;
    documents.getDocumentSource.mockResolvedValue({ instruction, conversationId: 'conversation-1' });
    residents.prepareAsk.mockImplementationOnce((content: string) =>
      Promise.resolve({ content, text: mentionsAsText(content), residents: [LAKEVIEW_MARIA] }),
    );

    await service.refineDocument('document-1', AUTHOR, 'make it firmer');
    await flushPromises();

    expect(residents.prepareAsk).toHaveBeenCalledWith(`/document ${instruction} : make it firmer`, [
      LAKEVIEW_MARIA.id,
    ]);
    expect(documents.generateDocument).toHaveBeenCalledWith(
      expect.objectContaining({ residents: [LAKEVIEW_MARIA], perResident: false }),
    );
  });
});

function guideSections(...anchors: string[]): DocsSection[] {
  const article = parseArticle(
    {
      title: 'Bill utilities from meter readings',
      summary: 'Bill tenants for electricity and water each month.',
      category: 'Billing',
      path: '/billing/utility-bills',
    },
    UTILITY_BILLS_MD,
    DOCS_BASE,
  );
  return anchors.map((anchor) => {
    const section = article?.sections.find((candidate) => candidate.ref.endsWith(`#${anchor}`));
    if (!section) throw new Error(`no section ${anchor}`);
    return section;
  });
}

describe('KitChatService app help', () => {
  it('answers a how-to question from the guide sections and saves the ones it cites', async () => {
    const { service, ai, data, docs, savedMessages } = build();
    docs.sectionsFor.mockResolvedValue(guideSections('monthly-run', 'readings'));
    const toolTexts = kitAnswers(
      ai,
      'Go to **Bills**, open **Billing tools** and choose **Utility run**.[1] Previous fills itself in [2][1].',
      [{ tool: 'help_guides', input: { question: 'How do I bill utilities this month?' } }],
    );

    await startTurn(service, AUTHOR, { content: 'How do I bill utilities this month?' });

    expect(docs.sectionsFor).toHaveBeenCalledWith(
      expect.objectContaining({ question: 'How do I bill utilities this month?', history: [] }),
    );
    expect(data.read).not.toHaveBeenCalled();
    expect(toolTexts[0]).toContain('Found 2 guide section(s)');
    expect(loopRequest(ai).describe()).toBe('tools: help_guides');
    const system = systemOf(ai);
    expect(system).toContain('LEASETING GUIDES');
    expect(system).toContain('[1] Bill utilities from meter readings › Bill a whole property this month');
    expect(system).toContain('choose **Utility run**');
    expect(system).toContain('[2] Bill utilities from meter readings › How meter readings carry over');
    // Nothing failed and no one asked for support, so the support website is not on offer.
    expect(system).toContain('[3] Residence Care › Download');
    expect(system).not.toContain('Icarus.Automation › Website');

    const saved = savedMessages.find((message) => message.role === KitChatRole.ASSISTANT) as
      | { content: string; sources: unknown }
      | undefined;
    expect(saved?.content).toBe(
      'Hey, Pat.\n\nGo to **Bills**, open **Billing tools** and choose **Utility run**.[1] Previous fills itself in.[2][1]',
    );
    expect(saved?.sources).toEqual([
      {
        kind: 'docs',
        title: 'Bill utilities from meter readings',
        section: 'Bill a whole property this month',
        url: 'http://docs.test/billing/utility-bills#monthly-run',
      },
      {
        kind: 'docs',
        title: 'Bill utilities from meter readings',
        section: 'How meter readings carry over',
        url: 'http://docs.test/billing/utility-bills#readings',
      },
    ]);
  });

  it('falls back when no guide covers the question, and cites nothing it was not given', async () => {
    const { service, ai, docs, savedMessages } = build();
    docs.sectionsFor.mockResolvedValue([]);
    kitAnswers(ai, "There's no guide for parking passes yet.[3] See https://docs.leaseting.com/parking.", [
      { tool: 'help_guides', input: { question: 'How do I sell a parking pass?' } },
    ]);

    await startTurn(service, AUTHOR, { content: 'How do I sell a parking pass?' });

    const system = systemOf(ai);
    expect(system).toContain('No Leaseting guide covers this question yet.');
    expect(system).toContain("Say politely\nthat there's no guide for that yet");
    expect(system).not.toContain('Bill utilities');
    const saved = savedMessages.find((message) => message.role === KitChatRole.ASSISTANT) as
      | { content: string; sources: unknown }
      | undefined;
    expect(saved?.sources).toEqual([]);
    expect(saved?.content).not.toMatch(/https?:|\[\d\]/);
  });

  it('reads no guides unless Kit asks for them, and offers none in the prompt', async () => {
    const { service, ai, data, docs } = build();
    data.read.mockResolvedValue({ kind: 'records', result: fixtureResult([]), shape: null, residents: [] });
    kitAnswers(ai, 'Nobody is overdue.', [{ tool: 'read_records', input: { dataset: 'unpaid_bills', filters: { overdueOnly: true } } }]);

    await startTurn(service, AUTHOR, { content: "Who's overdue?" });

    const [read] = data.read.mock.calls.at(-1) as [{ plan: DataPlan }];
    expect(read.plan).toMatchObject({ dataset: 'unpaid_bills', params: { overdueOnly: true } });
    expect(docs.sectionsFor).not.toHaveBeenCalled();
    expect(systemOf(ai)).not.toContain('LEASETING GUIDES');
  });

  it('streams a guide answer and hands back its sources with the saved message', async () => {
    const { service, tx, ai, docs } = build();
    docs.sectionsFor.mockResolvedValue(guideSections('readings'));
    kitAnswers(ai, ['Previous fills itself in.', '[1]'], [
      { tool: 'help_guides', input: { question: 'Do I type the previous reading every month?' } },
    ]);
    (tx.kitMessage.create as jest.Mock).mockImplementation(
      ({ data: row }: { data: { role: KitChatRole; content: string; sources?: unknown } }) =>
        Promise.resolve({ id: `message-${row.role}`, role: row.role, content: row.content, sources: row.sources, createdAt: NOW }),
    );

    const events: KitStreamEvent[] = [];
    await service.sendMessageStream(
      'conversation-1',
      AUTHOR,
      { content: 'Do I type the previous reading every month?' },
      (event) => events.push(event),
    );

    const done = events.at(-1);
    if (done?.event !== 'done') throw new Error('expected a done event');
    expect(events).toContainEqual({ event: 'delta', data: { text: '[1]' } });
    expect(done.data.message).toMatchObject({
      content: 'Previous fills itself in.[1]',
      sources: [
        {
          title: 'Bill utilities from meter readings',
          section: 'How meter readings carry over',
          url: 'http://docs.test/billing/utility-bills#readings',
        },
      ],
    });
  });

  it('reads saved sources back when a conversation is opened again', async () => {
    const { service, tenantPrisma } = build();
    const sources = [{ title: 'Bill utilities from meter readings', section: 'How meter readings carry over', url: 'http://docs.test/billing/utility-bills#readings' }];
    tenantPrisma.client.kitConversation.findFirst.mockResolvedValue({
      id: 'conversation-1',
      title: 'Utilities',
      updatedAt: NOW,
      messages: [
        { id: 'a', role: KitChatRole.ASSISTANT, content: 'Previous fills itself in.[1]', sources, createdAt: NOW },
        { id: 'b', role: KitChatRole.ASSISTANT, content: 'Old reply', sources: 'not a list', createdAt: NOW },
      ],
    });

    const conversation = await service.getConversation('conversation-1', AUTHOR.id);

    // Saved before sources had a kind: they read back as the web pages they were.
    expect(conversation.messages.map((message) => message.sources)).toEqual([
      sources.map((source) => ({ kind: 'docs', ...source })),
      [],
    ]);
  });

  it('gives the model earlier replies without their citation numbers', async () => {
    const { service, ai, docs, tenantPrisma } = build();
    tenantPrisma.client.kitConversation.findFirst.mockResolvedValue({
      _count: { messages: 0 },
      messages: [
        { role: KitChatRole.ASSISTANT, content: 'Choose Utility run.[1]' },
        { role: KitChatRole.USER, content: 'How do I bill utilities this month?' },
      ],
    });
    kitAnswers(ai, 'The same, for water.', [{ tool: 'help_guides', input: { question: 'And for water?' } }]);

    await sendTurn(service, 'conversation-1', AUTHOR, { content: 'And for water?' });

    expect(docs.sectionsFor).toHaveBeenCalledWith(
      expect.objectContaining({
        question: 'And for water?',
        history: [
          { role: 'user', content: 'How do I bill utilities this month?' },
          { role: 'assistant', content: 'Choose Utility run.' },
        ],
      }),
    );
    expect(loopRequest(ai).messages.map((message) => message.content)).toContain('Choose Utility run.');
    expect(loopRequest(ai).messages.map((message) => message.content)).not.toContain('Choose Utility run.[1]');
  });
});

describe('KitChatService app page links', () => {
  const PROPERTY_MANAGER = { ...AUTHOR, permissions: ['kit:use', 'properties:view'] as const };

  it('offers only the pages the asker may open, and saves a cited one as an app link', async () => {
    const { service, ai, savedMessages } = build();
    // [1] Residence Care, [2] Dashboard, [3] Properties, [4] Settings. No support website: nothing failed.
    kitAnswers(ai, 'Go to Properties and click New property.[3]');

    await startTurn(service, PROPERTY_MANAGER, { content: 'How do I add a property?' });

    const system = systemOf(ai);
    expect(system).toContain('[3] App page › Properties: cite it when you tell the user to open Properties.');
    expect(system).toContain('The New property button adds a property');
    expect(system).not.toContain('App page › Bills');
    expect(system).not.toContain('App page › Audit log');
    const saved = savedMessages.find((message) => message.role === KitChatRole.ASSISTANT) as
      | { content: string; sources: unknown }
      | undefined;
    expect(saved?.content).toBe('Hey, Pat.\n\nGo to Properties and click New property.[1]');
    expect(saved?.sources).toEqual([{ kind: 'app', title: 'Properties', section: null, route: '/properties' }]);
  });

  it('links no app page when the asker’s permissions are unknown', async () => {
    const { service, ai, savedMessages } = build();
    kitAnswers(ai, 'Go to Properties.[3]');

    await startTurn(service, AUTHOR, { content: 'How do I add a property?' });

    expect(systemOf(ai)).not.toMatch(/\[\d+\] App page ›/);
    const saved = savedMessages.find((message) => message.role === KitChatRole.ASSISTANT) as
      | { content: string; sources: unknown }
      | undefined;
    expect(saved?.sources).toEqual([]);
  });

  it('keeps the website as [1] in canned replies while app pages are on offer', async () => {
    const { service, savedMessages } = build();

    await startTurn(service, PROPERTY_MANAGER, { content: 'Who made you?' });

    const saved = savedMessages.find((message) => message.role === KitChatRole.ASSISTANT) as
      | { sources: unknown }
      | undefined;
    expect(saved?.sources).toEqual([expect.objectContaining({ kind: 'docs', url: 'https://icarusautomation.tech' })]);
  });
});

describe('KitChatService entities', () => {
  const STAFF = { ...AUTHOR, permissions: ['kit:use', 'bills:view', 'residents:view', 'leases:view', 'properties:view'] as Permission[] };
  const BILL = { type: 'bill' as const, id: 'bill-1', label: 'Rent · due 5 Jul 2026', sublabel: '₱12,500', status: 'OVERDUE' };
  const TENANT = { type: 'tenant' as const, id: LAKEVIEW_MARIA.id, label: 'Maria Santos', sublabel: 'Unit A1' };

  const MARIA_REPLY = 'Maria Santos is 42 days late on her ₱12,500.00 rent.';

  function recordsTurn(built: ReturnType<typeof build>, reply = MARIA_REPLY) {
    kitAnswers(built.ai, reply, [{ tool: 'read_records', input: { dataset: 'unpaid_bills', tenant: 'Maria' } }]);
    built.data.read.mockResolvedValue({
      kind: 'records',
      result: fixtureResult([withEntities(fixtureRow(), [BILL, TENANT])]),
      shape: null,
      residents: [LAKEVIEW_MARIA],
    });
  }

  function savedAssistant(built: ReturnType<typeof build>): { entities?: unknown } | undefined {
    const calls = built.tx.kitMessage.create.mock.calls as unknown as [{ data: { role: KitChatRole; entities?: unknown } }][];
    return calls.map(([args]) => args.data).find((data) => data.role === KitChatRole.ASSISTANT);
  }

  it('saves the records this turn read, named tenants first, deduped, without unset fields', async () => {
    const built = build();
    recordsTurn(built);

    await sendTurn(built.service, 'conversation-1', STAFF, { content: 'How late is Maria on rent?' });

    expect(savedAssistant(built)?.entities).toEqual([
      { type: 'tenant', id: LAKEVIEW_MARIA.id, label: 'Maria Santos', sublabel: 'Unit A1' },
      BILL,
    ]);
  });

  it('saves none for records the reply does not use', async () => {
    const built = build();
    recordsTurn(built, 'Here is a reminder you can send: Hi [Tenant name], your rent is overdue.');

    await sendTurn(built.service, 'conversation-1', STAFF, { content: 'How late is Maria on rent?' });

    expect(savedAssistant(built)?.entities).toEqual([]);
  });

  it('saves none when the asker’s permissions are unknown', async () => {
    const built = build();
    recordsTurn(built);

    await sendTurn(built.service, 'conversation-1', AUTHOR, { content: 'How late is Maria on rent?' });

    expect(savedAssistant(built)?.entities).toEqual([]);
  });

  it('saves none for a reply that read no records', async () => {
    const built = build();
    kitAnswers(built.ai, 'I help with tenants, bills and leases.');

    await sendTurn(built.service, 'conversation-1', STAFF, { content: 'What does Kit do?' });

    expect(built.data.read).not.toHaveBeenCalled();
    expect(savedAssistant(built)?.entities).toEqual([]);
  });

  it('links what each read of a two-part question returned, when the reply uses it', async () => {
    const built = build();
    const UNIT = { type: 'unit' as const, id: 'unit-101', label: 'Unit 101', sublabel: 'Sunrise Residences' };
    const LEASE = { type: 'lease' as const, id: 'lease-1', label: 'Lease · Unit 101' };
    built.data.find.mockResolvedValue({
      kind: 'found',
      query: '101',
      results: [fixtureResult([withEntities(fixtureRow({ residentName: 'Ana Cruz' }), [UNIT])])],
      properties: [],
      notes: [],
    });
    built.data.read.mockResolvedValue({
      kind: 'records',
      result: fixtureResult([withEntities(fixtureRow({ residentName: 'Ana Cruz' }), [LEASE])]),
      shape: null,
      residents: [],
    });
    kitAnswers(built.ai, 'Ana Cruz rents Unit 101, and her lease ends on 5 Jul 2026.', [
      { tool: 'find', input: { query: '101' } },
      { tool: 'read_records', input: { dataset: 'leases', tenant: 'Ana Cruz' } },
    ]);

    await sendTurn(built.service, 'conversation-1', STAFF, { content: 'Who is in 101 and when does the lease end?' });

    expect(loopRequest(built.ai).describe()).toBe('tools: find, read_records(leases)');
    expect(savedAssistant(built)?.entities).toEqual([UNIT, LEASE]);
  });

  it('streams the saved message with its entities field', async () => {
    const built = build();
    recordsTurn(built);
    built.tx.kitMessage.create.mockImplementation(((args: { data: { entities?: unknown } }) =>
      Promise.resolve({ id: 'message-assistant', role: KitChatRole.ASSISTANT, content: '', createdAt: NOW, sources: [], entities: args.data.entities })) as never);
    const events: KitStreamEvent[] = [];

    await built.service.sendMessageStream('conversation-1', STAFF, { content: 'How late is Maria on rent?' }, (event) => {
      events.push(event);
    });

    const done = events.find((event) => event.event === 'done');
    expect(done?.data).toMatchObject({ message: { entities: [expect.objectContaining({ type: 'tenant' }), BILL] } });
  });

  it('reads older messages, and malformed values, as no entities', async () => {
    const { service, tenantPrisma } = build();
    tenantPrisma.client.kitConversation.findFirst.mockResolvedValue({
      id: 'conversation-1',
      title: 'Old',
      updatedAt: NOW,
      messages: [
        { id: 'a', role: KitChatRole.ASSISTANT, content: 'Before chips', sources: [], createdAt: NOW },
        { id: 'b', role: KitChatRole.ASSISTANT, content: 'Null', sources: [], entities: null, createdAt: NOW },
        { id: 'c', role: KitChatRole.ASSISTANT, content: 'Bad', sources: [], entities: [{ type: 'invoice', id: 'x' }], createdAt: NOW },
        { id: 'd', role: KitChatRole.ASSISTANT, content: 'Good', sources: [], entities: [BILL], createdAt: NOW },
      ],
    });

    const conversation = await service.getConversation('conversation-1', AUTHOR.id);

    expect(conversation.messages.map((message) => message.entities)).toEqual([[], [], [], [BILL]]);
  });
});

describe('KitChatService drafts and honest gaps', () => {
  const LOAD_FAILURE = unavailableReply('english');
  const DRAFT = 'Hi [Tenant name], this is a friendly reminder that your rent of [Amount] is now two weeks overdue.';

  function assistantRow(saved: unknown[]): { content?: string; lookupFailed?: boolean } | undefined {
    return saved.find((entry) => (entry as { role: KitChatRole }).role === KitChatRole.ASSISTANT) as
      | { content?: string; lookupFailed?: boolean }
      | undefined;
  }

  it('drafts a reminder for a late tenant without a lookup', async () => {
    const { service, ai, data, savedMessages } = build();
    kitAnswers(ai, DRAFT);

    await startTurn(service, AUTHOR, {
      content: 'Draft a polite reminder for a tenant who is two weeks late on rent.',
    });

    expect(data.plan).not.toHaveBeenCalled();
    expect(systemOf(ai)).toContain('Never refuse a draft because records are\nmissing');
    expect(assistantRow(savedMessages)?.content).toContain(DRAFT);
    expect(assistantRow(savedMessages)).toMatchObject({ lookupFailed: false });
  });

  it('says what Kit cannot see when the records are not ones it reads, without calling it a failure', async () => {
    const { service, ai, savedMessages } = build();
    kitAnswers(ai, "I can't see the full work order list here. Open Work Orders to check them.");

    await startTurn(service, AUTHOR, { content: 'Which work orders are still open?' });

    const system = systemOf(ai);
    expect(system).toContain(
      'What you cannot read here: the full list of work orders (Work Orders; overdue and reopened ones are in Needs Attention Today)',
    );
    expect(system).toContain('never say a lookup failed');
    expect(system).not.toContain('Icarus.Automation › Website');
    expect(assistantRow(savedMessages)?.content).not.toContain(LOAD_FAILURE);
    expect(assistantRow(savedMessages)).toMatchObject({ lookupFailed: false });
  });

  it('ends on the load-failure line when a query errors, and stops looking further', async () => {
    const { service, ai, data, savedMessages } = build();
    data.read.mockResolvedValue({ kind: 'unavailable', reason: 'connection terminated' });
    kitAnswers(ai, 'Should never be written.', [
      { tool: 'read_records', input: { dataset: 'unpaid_bills', property: 'Lakeview' } },
      { tool: 'find', input: { query: 'Lakeview' } },
    ]);

    await startTurn(service, AUTHOR, { content: 'Which bills are unpaid at Lakeview?' });

    expect(data.find).not.toHaveBeenCalled();
    expect(assistantRow(savedMessages)).toMatchObject({ content: `Hey, Pat.\n\n${LOAD_FAILURE}`, lookupFailed: true });
  });

  it('ends on the failure line when a search or unit history errors', async () => {
    const built = build();
    built.data.unitHistory.mockResolvedValue({ kind: 'unavailable', reason: 'timeout' });
    kitAnswers(built.ai, 'Should never be written.', [{ tool: 'unit_history', input: { unit: '204' } }]);

    await startTurn(built.service, AUTHOR, { content: 'Who lived in 204 before?' });

    expect(assistantRow(built.savedMessages)?.content).toBe(
      "Hey, Pat.\n\nI couldn't load your leases just now, so I won't guess at names or amounts. Try asking again in a minute.",
    );
  });

  it('streams the failure line in place of a reply', async () => {
    const { service, ai, data } = build();
    data.find.mockResolvedValue({ kind: 'unavailable', reason: 'timeout' });
    kitAnswers(ai, 'Should never be written.', [{ tool: 'find', input: { query: 'Juan' } }]);
    const events: KitStreamEvent[] = [];

    await service.sendMessageStream('conversation-1', AUTHOR, { content: 'Where does Juan live?' }, (event) =>
      events.push(event),
    );

    const deltas = events.flatMap((event) => (event.event === 'delta' ? [event.data.text] : []));
    expect(deltas.join('')).toContain("I couldn't load your tenants just now");
    expect(deltas.join('')).not.toContain('Should never be written.');
  });
});

describe('KitChatService urgent questions and failed lookups', () => {
  const ADMIN = { ...AUTHOR, permissions: ['kit:use', 'morning_brief:view', 'bills:view'] as Permission[] };
  const SCREENSHOT_QUESTION = 'what are the urgent care that I need to look out for today?';
  const ATTENTION_RESULT = {
    dataset: { ...fixtureResult([]).dataset, id: 'attention', title: 'Needs Attention Today' },
    rows: [
      {
        propertyName: 'Brickstone Residences',
        kind: 'Overdue bill',
        item: 'Rent · Unit 4B · Maria Santos',
        why: '₱18,000 is 12 days past due.',
      },
    ],
    truncated: false,
    applied: ['needs attention today'],
  };
  const ATTENTION_LIST = [
    "Here's what needs attention today, the same list as the morning brief on the Dashboard:",
    '**Brickstone Residences**\n1. **Rent · Unit 4B · Maria Santos:** ₱18,000 is 12 days past due.',
  ].join('\n\n');
  // [1] is the Dashboard: the reply sends the user there, so it links it.
  const ATTENTION_REPLY = [
    "Hey, Pat.\n\nHere's what needs attention today, the same list as the morning brief on the Dashboard:[1]",
    '**Brickstone Residences**\n1. **Rent · Unit 4B · Maria Santos:** ₱18,000 is 12 days past due.',
  ].join('\n\n');
  const READ_ATTENTION = [{ tool: 'read_records', input: { dataset: 'attention' } }];
  const DASHBOARD_SOURCE = { kind: 'app', title: 'Dashboard', section: null, route: '/dashboard' };

  interface SavedReply {
    role: KitChatRole;
    content: string;
    sources?: unknown;
    lookupFailed?: boolean;
  }

  function savedReply(built: ReturnType<typeof build>): SavedReply | undefined {
    const created = (built.tx.kitMessage.create.mock.calls as unknown as [{ data: SavedReply }][])
      .map(([call]) => call.data)
      .filter((row) => row.role === KitChatRole.ASSISTANT);
    const saved: SavedReply[] = [...built.savedMessages.filter((row) => row.role === KitChatRole.ASSISTANT), ...created];
    return saved.at(-1);
  }

  it('hands Kit the attention list as written, and links the Dashboard the reply sends them to', async () => {
    const built = build();
    built.data.read.mockResolvedValue({ kind: 'records', result: ATTENTION_RESULT, shape: null, residents: [] });
    const toolTexts = kitAnswers(built.ai, ATTENTION_LIST, READ_ATTENTION);

    await startTurn(built.service, ADMIN, { content: SCREENSHOT_QUESTION });

    const [read] = built.data.read.mock.calls.at(-1) as [{ plan: DataPlan }];
    expect(read.plan).toMatchObject({ dataset: 'attention' });
    expect(built.data.plan).not.toHaveBeenCalled();
    expect(toolTexts[0]).toContain('Give it to the user as written');
    expect(toolTexts[0]).toContain(ATTENTION_LIST);
    expect(savedReply(built)).toMatchObject({ content: ATTENTION_REPLY, sources: [DASHBOARD_SOURCE], lookupFailed: false });
  });

  it('tells Kit the exact access line for a user without View morning brief', async () => {
    const built = build();
    built.data.read.mockResolvedValue({ kind: 'forbidden', dataset: 'attention' });
    const toolTexts = kitAnswers(built.ai, 'irrelevant', READ_ATTENTION);

    await startTurn(built.service, AUTHOR, { content: SCREENSHOT_QUESTION });

    expect(toolTexts[0]).toContain(
      "You don't have access to the morning brief, so I can't list what needs attention today. An admin can add View morning brief to your role.",
    );
    expect(savedReply(built)?.lookupFailed).toBe(false);
  });

  it('says a first failure plainly, with a retry and no support link', async () => {
    const built = build();
    built.data.read.mockResolvedValue({ kind: 'unavailable', reason: 'timeout', dataset: 'Needs Attention Today' });
    kitAnswers(built.ai, 'irrelevant', READ_ATTENTION);

    await startTurn(built.service, ADMIN, { content: SCREENSHOT_QUESTION });

    expect(savedReply(built)).toMatchObject({
      content:
        "Hey, Pat.\n\nI couldn't load today's list just now, so I won't guess at names or amounts. Try asking again in a minute.",
      sources: [],
      lookupFailed: true,
    });
  });

  it('points to Icarus.Automation support once lookups have failed twice in the conversation', async () => {
    const built = build();
    built.tenantPrisma.client.kitConversation.findFirst.mockResolvedValue({
      _count: { messages: 1 },
      messages: [{ role: KitChatRole.USER, content: SCREENSHOT_QUESTION }],
    });
    built.data.read.mockResolvedValue({ kind: 'unavailable', reason: 'timeout', dataset: 'Needs Attention Today' });
    kitAnswers(built.ai, 'irrelevant', READ_ATTENTION);

    await sendTurn(built.service, 'conversation-1', ADMIN, { content: SCREENSHOT_QUESTION });

    const saved = savedReply(built);
    expect(saved?.content).toBe(
      "I still can't load today's list, so I won't guess at names or amounts. If this keeps happening, Icarus.Automation support can sort it out.[1]",
    );
    expect(saved?.sources).toEqual([expect.objectContaining({ url: 'https://icarusautomation.tech' })]);
    expect(saved?.lookupFailed).toBe(true);
  });

  it('offers the support website when the user asks for support, without a failure', async () => {
    const built = build();

    await startTurn(built.service, ADMIN, { content: 'How do I contact support?' });

    expect(systemOf(built.ai)).toContain('Icarus.Automation › Website');
  });
});

describe('KitChatService lookups by unit, property and past lease', () => {
  const MANAGER = { ...AUTHOR, permissions: ['kit:use', 'residents:view', 'leases:view', 'properties:view'] as Permission[] };

  it('reads within the asker’s property limits, with the picked and recent tenants', async () => {
    const built = build();
    const limited = PropertyScope.forMember('manager', ['property-1']);
    const service = new KitChatService(
      built.tenantPrisma as unknown as TenantPrismaService,
      {} as PrismaService,
      built.ai as unknown as AiService,
      built.documents as unknown as KitDocumentService,
      built.data as unknown as KitDataService,
      propertyScopeServiceFor(limited),
      built.residents as unknown as KitResidentsService,
      built.docs as unknown as KitDocsService,
      built.billDrafts as unknown as KitBillDraftService,
    );
    built.data.find.mockResolvedValue({ kind: 'found', query: '101', results: [], properties: [], notes: ['Nothing matches "101".'] });
    const toolTexts = kitAnswers(built.ai, 'No unit 101 in your properties.', [{ tool: 'find', input: { query: '101' } }]);

    await sendTurn(service, 'conversation-1', MANAGER, { content: 'Who is the tenant of 101?' });

    expect(built.data.find).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: 'organization-1', propertyScope: limited, residents: [], recentResidentIds: [] }),
      { query: '101' },
    );
    expect(toolTexts[0]).toContain('Nothing matches "101".');
  });

  it('gives Kit a unit’s current and past leases, and links the ones the reply names', async () => {
    const built = build();
    const LEASE = { type: 'lease' as const, id: 'lease-old', label: 'Lease · Unit 204' };
    built.data.unitHistory.mockResolvedValue({
      kind: 'records',
      unit: { id: 'unit-204', unitNo: '204', propertyId: 'property-1', propertyName: 'Sunrise Residences', isArchived: false },
      result: fixtureResult([withEntities(fixtureRow({ residentName: 'Jose Rizal' }), [LEASE])]),
    });
    const toolTexts = kitAnswers(built.ai, 'Jose Rizal rented 204 before, until 5 Jul 2026.', [
      { tool: 'unit_history', input: { unit: '204', property: 'Sunrise' } },
    ]);

    await sendTurn(built.service, 'conversation-1', MANAGER, { content: 'Sino ang dating tenant sa 204 sa Sunrise?' });

    expect(built.data.unitHistory).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: 'organization-1' }),
      { unit: '204', property: 'Sunrise' },
      expect.any(Number),
    );
    expect(toolTexts[0]).toContain('Unit 204 at Sunrise Residences: every lease on record, newest first.');
    expect(systemOf(built.ai)).toContain('The latest message is in Filipino or Taglish. Reply in natural Taglish');
    expect(toolTexts[0]).toContain('Jose Rizal');
    const saved = (built.tx.kitMessage.create.mock.calls as unknown as [{ data: { role: KitChatRole; entities?: unknown } }][])
      .map(([args]) => args.data)
      .find((row) => row.role === KitChatRole.ASSISTANT);
    expect(saved?.entities).toEqual([LEASE]);
  });

  it('asks which property when a unit number is in several, and links nothing', async () => {
    const built = build();
    built.data.unitHistory.mockResolvedValue({
      kind: 'ambiguous_unit',
      unitNo: '101',
      candidates: [
        { id: 'u1', unitNo: '101', propertyId: 'p1', propertyName: 'Sunrise Residences', isArchived: false },
        { id: 'u2', unitNo: '101', propertyId: 'p2', propertyName: 'Palm Court', isArchived: false },
      ],
    });
    const toolTexts = kitAnswers(built.ai, 'Unit 101 at Sunrise Residences or at Palm Court?', [
      { tool: 'unit_history', input: { unit: '101' } },
    ]);

    await sendTurn(built.service, 'conversation-1', MANAGER, { content: 'Who lived in 101 before?' });

    expect(toolTexts[0]).toContain('- Unit 101 at Sunrise Residences');
    expect(toolTexts[0]).toContain('- Unit 101 at Palm Court');
    expect(toolTexts[0]).toContain('Ask which property they mean');
  });

  it('narrows a list to the property the user named, and says so when none matches', async () => {
    const built = build();
    built.data.read.mockResolvedValueOnce({
      kind: 'property',
      match: { kind: 'no_match', search: 'Sunrse', known: ['Sunrise Residences', 'Palm Court'] },
    });
    const toolTexts = kitAnswers(built.ai, 'Which property do you mean?', [
      { tool: 'read_records', input: { dataset: 'unpaid_bills', property: 'Sunrse' } },
    ]);

    await sendTurn(built.service, 'conversation-1', MANAGER, { content: 'Who owes at Sunrse?' });

    expect(built.data.read).toHaveBeenCalledWith(
      expect.objectContaining({ plan: { topic: 'in_scope', shape: null, dataset: 'unpaid_bills', params: { property: 'Sunrse' } } }),
    );
    expect(toolTexts[0]).toContain('None of their properties matches "Sunrse". Their properties include: Sunrise Residences; Palm Court.');
  });
});

describe('KitChatService bill proposals', () => {
  const MANAGER = { ...AUTHOR, permissions: ['kit:use', 'bills:manage', 'residents:view'] as Permission[] };
  const RENT: BillProposal = {
    kind: 'LEASE',
    leaseId: 'lease-1',
    chargeItemId: null,
    type: BillType.RENT,
    label: 'Rent',
    amount: 18000,
    dueDate: '2027-01-05',
    notes: null,
    tenant: { id: 'resident-maria', name: 'Maria Santos' },
    unit: { id: 'unit-4b', unitNo: '4B' },
    property: { id: 'property-mabini', name: 'Mabini Residences' },
  };
  const PROPOSE = { tool: 'propose_bill', input: { tenant: 'Maria Santos', charge: 'rent', amount: 18000, dueDate: '2027-01-05' } };
  const REPLY = 'I prepared the rent bill for Maria Santos. Confirm it on the card when it looks right.';

  function storedProposal(overrides: Partial<StoredProposal> = {}): StoredProposal {
    return {
      id: 'proposal-1',
      type: KitActionType.CREATE_BILL,
      status: KitActionStatus.PENDING,
      payload: RENT,
      billId: null,
      createdAt: NOW,
      confirmedAt: null,
      cancelledAt: null,
      ...overrides,
    };
  }

  /** The chat build, with a transaction that can save proposals and a draft that proposes rent. */
  function buildWithProposals() {
    const built = build();
    const proposals = {
      createManyAndReturn: jest.fn().mockResolvedValue([storedProposal()]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    };
    Object.assign(built.tx, { kitActionProposal: proposals });
    built.billDrafts.draftBill.mockResolvedValue({ kind: 'proposal', proposal: RENT });
    kitAnswers(built.ai, REPLY, [PROPOSE]);
    return { ...built, proposals };
  }

  it('saves the proposal with the reply that opens a conversation, and sends it in done', async () => {
    const built = buildWithProposals();
    built.tx.kitMessage.findMany.mockResolvedValue([
      { id: 'message-user', role: KitChatRole.USER, content: 'Bill Maria rent', createdAt: NOW },
      { id: 'message-assistant', role: KitChatRole.ASSISTANT, content: REPLY, createdAt: NOW, actionProposals: [storedProposal()] },
    ]);

    const done = await streamDone((emit) =>
      built.service.startConversationStream(MANAGER, { content: 'Bill Maria Santos ₱18,000 rent due Jan 5' }, emit),
    );

    const [{ data }] = built.tx.kitMessage.createMany.mock.calls[0] as [{ data: { id?: string; role: KitChatRole }[] }];
    const replyId = data.find((row) => row.role === KitChatRole.ASSISTANT)?.id;
    expect(replyId).toEqual(expect.any(String));
    expect(built.proposals.createManyAndReturn).toHaveBeenCalledWith({
      data: [
        {
          organizationId: 'organization-1',
          conversationId: 'conversation-1',
          messageId: replyId,
          requestedById: 'user-1',
          type: KitActionType.CREATE_BILL,
          payload: RENT,
          createdAt: expect.any(Date) as Date,
        },
      ],
      select: expect.objectContaining({ id: true, status: true, billId: true }) as unknown,
    });
    expect(done.conversation?.messages.at(-1)?.actionProposals).toEqual([
      {
        id: 'proposal-1',
        type: KitActionType.CREATE_BILL,
        status: KitActionStatus.PENDING,
        billId: null,
        createdAt: NOW,
        confirmedAt: null,
        cancelledAt: null,
        bill: expect.objectContaining({ kind: 'LEASE', leaseId: 'lease-1', label: 'Rent', amount: '18000.00', dueDate: '2027-01-05' }) as unknown,
      },
    ]);
  });

  it('saves the proposal with a reply in an open conversation, and sends it in done', async () => {
    const built = buildWithProposals();

    const done = await streamDone((emit) =>
      built.service.sendMessageStream('conversation-1', MANAGER, { content: 'Bill Maria Santos rent' }, emit),
    );

    // The user's message is created first, then the reply that carries the card.
    const reply = (await built.tx.kitMessage.create.mock.results[1].value) as { id: string };
    expect(built.proposals.createManyAndReturn).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [expect.objectContaining({ conversationId: 'conversation-1', messageId: reply.id, requestedById: 'user-1' })],
      }),
    );
    expect(done.message?.actionProposals).toEqual([expect.objectContaining({ id: 'proposal-1', status: KitActionStatus.PENDING })]);
    expect(done.messages?.[0].actionProposals).toHaveLength(1);
  });

  it('saves nothing when the asker may not create bills, and tells them why', async () => {
    const built = buildWithProposals();
    built.billDrafts.draftBill.mockResolvedValue({ kind: 'forbidden' });
    const results = kitAnswers(built.ai, BILLS_MANAGE_DENIED, [PROPOSE]);

    const message = await sendTurn(built.service, 'conversation-1', { ...AUTHOR, permissions: ['kit:use'] }, { content: 'Bill Maria rent' });

    expect(results[0]).toContain(BILLS_MANAGE_DENIED);
    expect(built.proposals.createManyAndReturn).not.toHaveBeenCalled();
    expect(message.actionProposals).toEqual([]);
  });

  it('proposes nothing when a lookup in the turn failed', async () => {
    const built = buildWithProposals();
    built.data.read.mockResolvedValue({ kind: 'unavailable', reason: 'down', dataset: 'Unpaid bills' });
    kitAnswers(built.ai, REPLY, [PROPOSE, { tool: 'read_records', input: { dataset: 'unpaid_bills' } }]);

    const message = await sendTurn(built.service, 'conversation-1', MANAGER, { content: 'Bill Maria rent and show unpaid' });

    expect(built.proposals.createManyAndReturn).not.toHaveBeenCalled();
    expect(message.actionProposals).toEqual([]);
  });

  it('reads the open proposals back to Kit, and cancels the one a correction replaces', async () => {
    const built = buildWithProposals();
    built.tenantPrisma.client.kitConversation.findFirst.mockResolvedValue({
      messages: [],
      _count: { messages: 0 },
      actionProposals: [storedProposal({ id: 'proposal-old' })],
    });
    const corrected = { ...RENT, amount: 17500 };
    built.billDrafts.draftBill.mockResolvedValue({ kind: 'proposal', proposal: corrected });
    kitAnswers(built.ai, REPLY, [{ tool: 'propose_bill', input: { ...PROPOSE.input, amount: 17500, replaces: 'P1' } }]);

    await sendTurn(built.service, 'conversation-1', MANAGER, { content: 'Make that 17,500 instead' });

    expect(systemOf(built.ai)).toContain('OPEN BILL PROPOSALS');
    expect(systemOf(built.ai)).toContain(
      '- P1: Rent, ₱18,000.00, due 2027-01-05, for Maria Santos, unit 4B at Mabini Residences',
    );
    expect(built.proposals.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['proposal-old'] }, conversationId: 'conversation-1', status: KitActionStatus.PENDING },
      data: { status: KitActionStatus.CANCELLED, cancelledAt: expect.any(Date) as Date },
    });
    expect(built.proposals.createManyAndReturn).toHaveBeenCalledWith(
      expect.objectContaining({ data: [expect.objectContaining({ payload: corrected })] }),
    );
  });

  it('shows each proposal’s current status and bill when the conversation reloads', async () => {
    const built = build();
    const confirmed = storedProposal({ status: KitActionStatus.CONFIRMED, billId: 'bill-1', confirmedAt: NOW });
    built.tenantPrisma.client.kitConversation.findFirst.mockResolvedValue({
      id: 'conversation-1',
      title: 'Bill Maria rent',
      updatedAt: NOW,
      messages: [
        { id: 'message-assistant', role: KitChatRole.ASSISTANT, content: REPLY, createdAt: NOW, actionProposals: [confirmed] },
      ],
    });

    const detail = await built.service.getConversation('conversation-1', 'user-1');

    expect(built.tenantPrisma.client.kitConversation.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'conversation-1', userId: 'user-1' },
        select: expect.objectContaining({
          messages: expect.objectContaining({
            select: expect.objectContaining({
              actionProposals: expect.objectContaining({ orderBy: { createdAt: 'asc' } }) as unknown,
            }) as unknown,
          }) as unknown,
        }) as unknown,
      }),
    );
    expect(detail.messages[0].actionProposals).toEqual([
      expect.objectContaining({ id: 'proposal-1', status: KitActionStatus.CONFIRMED, billId: 'bill-1', confirmedAt: NOW }),
    ]);
  });
});
