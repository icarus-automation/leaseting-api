import { ForbiddenException } from '@nestjs/common';
import { KitChatRole, KitDocumentFormat, KitDocumentStatus } from '@prisma/client';

import type { AiService } from '../../../core/ai/ai.service';
import type { PrismaService } from '../../../core/database/prisma.service';
import { runInTenantTransaction } from '../../../core/database/tenant-context';
import type { TenantPrismaService } from '../../../core/database/tenant-prisma.service';
import type { DataPlan } from '../data/data-plan';
import type { KitDataService } from '../data/kit-data.service';
import type { KitDocumentService } from '../documents/kit-document.service';
import type { KitDocsService } from '../docs/kit-docs.service';
import type { KitResidentsService } from '../residents/kit-residents.service';
import type { KitResident } from '../residents/resident-lookup';
import { mentionsAsText, writeMention } from '../residents/resident-mention.util';
import type { ResidentTarget, ResidentTargetRequest } from '../data/kit-data.service';
import { KitChatService } from './kit-chat.service';
import { unavailableReply } from './kit-known-ask';
import type { KitStreamEvent } from './kit-chat-stream';
import { propertyScopeServiceFor } from '../../../core/auth/property-scope.fixture';
import { fixtureResult, fixtureRow } from '../data/dataset-fixture';
import { withEntities } from '../data/kit-entity';
import type { Permission } from '../../../core/auth/permissions';
import { DOCS_BASE, UTILITY_BILLS_MD } from '../docs/docs-fixture';
import { type DocsSection, parseArticle } from '../docs/docs-library.util';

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

  const ai = {
    text: jest.fn().mockResolvedValue('Ordinary answer'),
    streamText: jest.fn().mockImplementation((_request, onDelta: (text: string) => void) => {
      onDelta('Ordinary ');
      onDelta('answer');
      return Promise.resolve('Ordinary answer');
    }),
  };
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
  );

  return { service, tx, ai, data, docs, documents, document, savedMessages, residents, tenantPrisma };
}

beforeEach(() => jest.clearAllMocks());

describe('KitChatService document routing', () => {
  it('writes a notice in chat even when the router suggests a letter file', async () => {
    const { service, data, ai, documents } = build();
    data.plan.mockResolvedValue({ ok: true, plan: { topic: 'in_scope', shape: 'letter' } });
    data.read.mockResolvedValue({ kind: 'no_records_needed', shape: 'letter' });

    await service.startConversation(AUTHOR, { content: 'Write a notice to tenants about water interruption' });

    expect(ai.text).toHaveBeenCalledTimes(1);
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

    await service.sendMessage('conversation-1', AUTHOR, { content: 'Make that a PDF' });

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

    await service.startConversation(
      { ...AUTHOR, permissions: ['kit:use'] },
      { content: 'Make a PDF of parking stays today' },
    );

    expect(savedMessages.at(-1)?.content).toContain("You don't have access to parking data.");
    expect(documents.createPendingDocument).not.toHaveBeenCalled();
  });

  it('starts the document path for a natural Excel export request', async () => {
    const { service, data, documents, document } = build();
    data.plan.mockResolvedValue({ ok: true, plan: EXPORT_PLAN });

    const conversation = await service.startConversation(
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
  });

  it('routes a natural document request inside an existing conversation', async () => {
    const { service, data, documents, document } = build();
    data.plan.mockResolvedValue({ ok: true, plan: EXPORT_PLAN });

    const reply = await service.sendMessage(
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

    const conversation = await service.startConversation(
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
      { content: 'How do I record a partial payment?' },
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

    await service.startConversation(AUTHOR, { content: 'Who created you?' });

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
      { content: 'How do I record a partial payment?' },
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
      { content: 'How do I record a partial payment?' },
      () => undefined,
      abort.signal,
    );

    expect(tx.kitMessage.createMany).not.toHaveBeenCalled();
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
      { content: 'Export unpaid tenants to Excel' },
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

    await service.sendMessage('conversation-1', AUTHOR, body);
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

    await service.startConversation(AUTHOR, { content: 'Create a PDF notice of late payment for Maria Santos' });

    const reply = savedMessages.find((message) => message.role === KitChatRole.ASSISTANT)?.content ?? '';
    expect(reply).toContain('2 tenants match “Maria Santos”');
    expect(reply).toContain('**Maria Santos**, Unit 102, Brickstone Boarding House');
    expect(reply).toContain('**Maria Santos**, Unit A1, Lakeview Residences');
    expect(reply).toContain('Which one do you mean?');
    expect(documents.createPendingDocument).not.toHaveBeenCalled();
    expect(documents.generateDocument).not.toHaveBeenCalled();
  });

  it('rejects a mention outside the asker’s scope before anything is read or saved', async () => {
    const { service, tx, data, residents } = build();
    residents.prepareAsk.mockRejectedValueOnce(new ForbiddenException('out of scope'));

    await expect(
      service.sendMessage('conversation-1', AUTHOR, {
        content: `Notice for ${writeMention('Joy Mendoza', ACE.id)}`,
        mentions: [ACE.id],
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(data.plan).not.toHaveBeenCalled();
    expect(data.read).not.toHaveBeenCalled();
    expect(tx.kitMessage.create).not.toHaveBeenCalled();
  });

  it('gives Kit the picked tenant’s id, name and unit, and the message as plain text', async () => {
    const built = build();
    const { service, ai, data } = built;
    data.plan.mockResolvedValue({
      ok: true,
      plan: { topic: 'in_scope', shape: null, dataset: 'unpaid_bills', params: {} },
    });
    data.read.mockResolvedValue({
      kind: 'records',
      result: fixtureResult([fixtureRow()]),
      shape: null,
      residents: [LAKEVIEW_MARIA],
    });
    const body = pickedAsk(built, (maria) => `How late is ${maria} on rent?`, [LAKEVIEW_MARIA]);

    await service.sendMessage('conversation-1', AUTHOR, body);

    expect(data.read).toHaveBeenCalledWith(expect.objectContaining({ residents: [LAKEVIEW_MARIA] }));
    const [[request]] = ai.text.mock.calls as [[{ system: string; messages: { content: string }[] }]];
    expect(request.system).toContain(
      `- Maria Santos, Unit A1, Lakeview Residences (tenant id ${LAKEVIEW_MARIA.id})`,
    );
    expect(request.messages.at(-1)?.content).toBe('How late is Maria Santos on rent?');
  });

  it('reads earlier mentions as names for the model, and hands their ids on to settle a tie', async () => {
    const { service, data, tenantPrisma } = build();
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
    data.plan.mockResolvedValue({
      ok: true,
      plan: { topic: 'in_scope', shape: null, dataset: null, params: null },
    });
    data.read.mockResolvedValue({ kind: 'no_records_needed', shape: null });

    await service.sendMessage('conversation-1', AUTHOR, { content: 'How much does Maria Santos owe?' });

    expect(data.read).toHaveBeenCalledWith(
      expect.objectContaining({
        recentResidentIds: [LAKEVIEW_MARIA.id],
        history: [
          { role: 'user', content: 'Notice for Maria Santos' },
          { role: 'assistant', content: 'Here is the notice.' },
        ],
      }),
    );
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

const APP_HELP_PLAN: DataPlan = { topic: 'app_help', shape: null, dataset: null, params: null };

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

function systemOf(mock: jest.Mock): string {
  const calls = mock.mock.calls as [{ system: string }][];
  return calls.at(-1)?.[0].system ?? '';
}

describe('KitChatService app help', () => {
  it('answers a how-to question from the guide sections and saves the ones it cites', async () => {
    const { service, ai, data, docs, savedMessages } = build();
    data.plan.mockResolvedValue({ ok: true, plan: APP_HELP_PLAN });
    docs.sectionsFor.mockResolvedValue(guideSections('monthly-run', 'readings'));
    ai.text.mockResolvedValue(
      'Go to **Bills**, open **Billing tools** and choose **Utility run**.[1] Previous fills itself in [2][1].',
    );

    await service.startConversation(AUTHOR, { content: 'How do I bill utilities this month?' });

    expect(docs.sectionsFor).toHaveBeenCalledWith(
      expect.objectContaining({ question: 'How do I bill utilities this month?', history: [] }),
    );
    expect(data.read).not.toHaveBeenCalled();
    const system = systemOf(ai.text);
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
    const { service, ai, data, docs, savedMessages } = build();
    data.plan.mockResolvedValue({ ok: true, plan: APP_HELP_PLAN });
    docs.sectionsFor.mockResolvedValue([]);
    ai.text.mockResolvedValue("There's no guide for parking passes yet.[3] See https://docs.leaseting.com/parking.");

    await service.startConversation(AUTHOR, { content: 'How do I sell a parking pass?' });

    const system = systemOf(ai.text);
    expect(system).toContain('No Leaseting guide covers this question yet.');
    expect(system).toContain("Say politely\nthat there's no guide for that yet");
    expect(system).not.toContain('Bill utilities');
    const saved = savedMessages.find((message) => message.role === KitChatRole.ASSISTANT) as
      | { content: string; sources: unknown }
      | undefined;
    expect(saved?.sources).toEqual([]);
    expect(saved?.content).not.toMatch(/https?:|\[\d\]/);
  });

  it('keeps a data question on the data path, without reading the guides', async () => {
    const { service, data, docs } = build();
    data.read.mockResolvedValue({ kind: 'unavailable', reason: 'offline' });

    await service.startConversation(AUTHOR, { content: "Who's overdue?" });

    const [read] = data.read.mock.calls.at(-1) as [{ plan: DataPlan }];
    expect(read.plan.dataset).toBe('unpaid_bills');
    expect(docs.sectionsFor).not.toHaveBeenCalled();
  });

  it('never reads the guides for a routed records question', async () => {
    const { service, data, docs } = build();
    data.plan.mockResolvedValue({
      ok: true,
      plan: { topic: 'in_scope', shape: null, dataset: 'payments', params: {} },
    });
    data.read.mockResolvedValue({ kind: 'unavailable', reason: 'offline' });

    await service.startConversation(AUTHOR, { content: 'What did I collect last month?' });

    expect(data.read).toHaveBeenCalled();
    expect(docs.sectionsFor).not.toHaveBeenCalled();
  });

  it('streams a guide answer and hands back its sources with the saved message', async () => {
    const { service, tx, ai, data, docs } = build();
    data.plan.mockResolvedValue({ ok: true, plan: APP_HELP_PLAN });
    docs.sectionsFor.mockResolvedValue(guideSections('readings'));
    ai.streamText.mockImplementation((_request, onDelta: (text: string) => void) => {
      onDelta('Previous fills itself in.');
      onDelta('[1]');
      return Promise.resolve('Previous fills itself in.[1]');
    });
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
    const { service, ai, data, docs, tenantPrisma } = build();
    tenantPrisma.client.kitConversation.findFirst.mockResolvedValue({
      _count: { messages: 0 },
      messages: [
        { role: KitChatRole.ASSISTANT, content: 'Choose Utility run.[1]' },
        { role: KitChatRole.USER, content: 'How do I bill utilities this month?' },
      ],
    });
    data.plan.mockResolvedValue({ ok: true, plan: APP_HELP_PLAN });

    await service.sendMessage('conversation-1', AUTHOR, { content: 'And for water?' });

    expect(docs.sectionsFor).toHaveBeenCalledWith(
      expect.objectContaining({
        question: 'And for water?',
        history: [
          { role: 'user', content: 'How do I bill utilities this month?' },
          { role: 'assistant', content: 'Choose Utility run.' },
        ],
      }),
    );
    const [request] = ai.text.mock.calls.at(-1) as [{ messages: { content: string }[] }];
    expect(request.messages.map((message) => message.content)).not.toContain('Choose Utility run.[1]');
  });
});

describe('KitChatService app page links', () => {
  const PROPERTY_MANAGER = { ...AUTHOR, permissions: ['kit:use', 'properties:view'] as const };

  it('offers only the pages the asker may open, and saves a cited one as an app link', async () => {
    const { service, ai, data, docs, savedMessages } = build();
    data.plan.mockResolvedValue({ ok: true, plan: APP_HELP_PLAN });
    docs.sectionsFor.mockResolvedValue([]);
    // [1] Residence Care, [2] Dashboard, [3] Properties, [4] Settings. No support website: nothing failed.
    ai.text.mockResolvedValue('Go to Properties and click New property.[3]');

    await service.startConversation(PROPERTY_MANAGER, { content: 'How do I add a property?' });

    const system = systemOf(ai.text);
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
    const { service, ai, data, docs, savedMessages } = build();
    data.plan.mockResolvedValue({ ok: true, plan: APP_HELP_PLAN });
    docs.sectionsFor.mockResolvedValue([]);
    ai.text.mockResolvedValue('Go to Properties.[3]');

    await service.startConversation(AUTHOR, { content: 'How do I add a property?' });

    expect(systemOf(ai.text)).not.toMatch(/\[\d+\] App page ›/);
    const saved = savedMessages.find((message) => message.role === KitChatRole.ASSISTANT) as
      | { content: string; sources: unknown }
      | undefined;
    expect(saved?.sources).toEqual([]);
  });

  it('keeps the website as [1] in canned replies while app pages are on offer', async () => {
    const { service, savedMessages } = build();

    await service.startConversation(PROPERTY_MANAGER, { content: 'Who made you?' });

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
    built.ai.text.mockResolvedValue(reply);
    built.ai.streamText.mockImplementation((_request, onDelta: (text: string) => void) => {
      onDelta(reply);
      return Promise.resolve(reply);
    });
    built.data.plan.mockResolvedValue({
      ok: true,
      plan: { topic: 'in_scope', shape: null, dataset: 'unpaid_bills', params: {} },
    });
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

    await built.service.sendMessage('conversation-1', STAFF, { content: 'How late is Maria on rent?' });

    expect(savedAssistant(built)?.entities).toEqual([
      { type: 'tenant', id: LAKEVIEW_MARIA.id, label: 'Maria Santos', sublabel: 'Unit A1' },
      BILL,
    ]);
  });

  it('saves none for records the reply does not use', async () => {
    const built = build();
    recordsTurn(built, 'Here is a reminder you can send: Hi [Tenant name], your rent is overdue.');

    await built.service.sendMessage('conversation-1', STAFF, { content: 'How late is Maria on rent?' });

    expect(savedAssistant(built)?.entities).toEqual([]);
  });

  it('saves none when the asker’s permissions are unknown', async () => {
    const built = build();
    recordsTurn(built);

    await built.service.sendMessage('conversation-1', AUTHOR, { content: 'How late is Maria on rent?' });

    expect(savedAssistant(built)?.entities).toEqual([]);
  });

  it('saves none for a reply that read no records', async () => {
    const built = build();
    built.data.plan.mockResolvedValue({ ok: true, plan: { topic: 'in_scope', shape: null, dataset: null, params: null } });
    built.data.read.mockResolvedValue({ kind: 'no_records_needed', shape: null });

    await built.service.sendMessage('conversation-1', STAFF, { content: 'What does Kit do?' });

    expect(savedAssistant(built)?.entities).toEqual([]);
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
  const NO_DATASET: DataPlan = { topic: 'in_scope', shape: null, dataset: null, params: null };

  function assistantText(saved: unknown[]): string {
    const message = saved.find((entry) => (entry as { role: KitChatRole }).role === KitChatRole.ASSISTANT);
    return (message as { content?: string } | undefined)?.content ?? '';
  }

  it('drafts a reminder for a late tenant instead of listing due bills', async () => {
    const { service, ai, data, savedMessages } = build();
    data.plan.mockResolvedValue({ ok: true, plan: NO_DATASET });
    data.read.mockResolvedValue({ kind: 'no_records_needed', shape: null });
    ai.text.mockResolvedValue(DRAFT);

    await service.startConversation(AUTHOR, {
      content: 'Draft a polite reminder for a tenant who is two weeks late on rent.',
    });

    expect(data.plan).toHaveBeenCalled();
    expect(systemOf(ai.text)).toContain('Never refuse a draft because records are\nmissing');
    expect(assistantText(savedMessages)).toContain(DRAFT);
    expect(assistantText(savedMessages)).not.toContain(LOAD_FAILURE);
  });

  it('still answers through the model, not the load-failure line, when the router fails', async () => {
    const { service, ai, data, savedMessages } = build();
    ai.text.mockResolvedValue(DRAFT);

    await service.startConversation(AUTHOR, { content: 'Where is the polite reminder?' });

    expect(data.read).not.toHaveBeenCalled();
    const system = systemOf(ai.text);
    expect(system).toContain('The records lookup did not respond for this message');
    expect(system).toContain('Say nothing about why.');
    expect(assistantText(savedMessages)).toContain(DRAFT);
    expect(assistantText(savedMessages)).not.toContain(LOAD_FAILURE);
    // The router failing is a failed lookup: it counts toward offering support.
    expect(savedMessages.find((message) => message.role === KitChatRole.ASSISTANT)).toMatchObject({ lookupFailed: true });
  });

  it('says what Kit cannot see when the records are not ones it reads, without calling it a failure', async () => {
    const { service, ai, data, savedMessages } = build();
    data.plan.mockResolvedValue({ ok: true, plan: NO_DATASET });
    data.read.mockResolvedValue({ kind: 'no_records_needed', shape: null });
    ai.text.mockResolvedValue("I can't see the full work order list here. Open Work Orders to check them.");

    await service.startConversation(AUTHOR, { content: 'Which work orders are still open?' });

    const system = systemOf(ai.text);
    expect(system).toContain('No records were read for this message, and nothing failed.');
    expect(system).toContain("Never say a lookup failed or that records couldn't be loaded: none was tried.");
    expect(system).toContain('parking totals');
    expect(system).toContain('the full list of work orders (Work Orders; overdue and reopened ones are in Needs Attention Today)');
    expect(system).not.toContain('Icarus.Automation › Website');
    expect(assistantText(savedMessages)).not.toContain(LOAD_FAILURE);
    expect(savedMessages.find((message) => message.role === KitChatRole.ASSISTANT)).toMatchObject({ lookupFailed: false });
  });

  it('treats a dataset Kit has no handler for as a failed lookup, said plainly', async () => {
    const { service, ai, data, savedMessages } = build();
    data.plan.mockResolvedValue({ ok: true, plan: NO_DATASET });
    data.read.mockResolvedValue({ kind: 'unsupported', dataset: 'work_orders', shape: null });

    await service.startConversation(AUTHOR, { content: 'Which work orders are still open?' });

    expect(ai.text).not.toHaveBeenCalled();
    expect(assistantText(savedMessages)).toBe(`Hey, Pat.\n\n${LOAD_FAILURE}`);
  });

  it('gives the load-failure line only when a query actually errored', async () => {
    const { service, ai, data, savedMessages } = build();
    data.plan.mockResolvedValue({ ok: true, plan: { ...NO_DATASET, dataset: 'unpaid_bills', params: {} } });
    data.read.mockResolvedValue({ kind: 'unavailable', reason: 'connection terminated' });

    await service.startConversation(AUTHOR, { content: 'Which bills are unpaid at Lakeview?' });

    expect(ai.text).not.toHaveBeenCalled();
    expect(assistantText(savedMessages)).toContain(LOAD_FAILURE);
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
  // [1] is the Dashboard: the reply sends the user there, so it links it.
  const ATTENTION_REPLY = [
    "Hey, Pat.\n\nHere's what needs attention today, the same list as the morning brief on the Dashboard:[1]",
    '**Brickstone Residences**\n1. **Rent · Unit 4B · Maria Santos:** ₱18,000 is 12 days past due.',
  ].join('\n\n');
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

  it('answers the bug-report question from the attention list, greeting the user by name', async () => {
    const built = build();
    built.data.read.mockResolvedValue({ kind: 'records', result: ATTENTION_RESULT, residents: [] });

    await built.service.startConversation(ADMIN, { content: SCREENSHOT_QUESTION });

    const [read] = built.data.read.mock.calls.at(-1) as [{ plan: DataPlan }];
    expect(read.plan).toMatchObject({ dataset: 'attention' });
    expect(built.data.plan).not.toHaveBeenCalled();
    expect(built.ai.text).not.toHaveBeenCalled();
    expect(savedReply(built)).toMatchObject({ content: ATTENTION_REPLY, sources: [DASHBOARD_SOURCE], lookupFailed: false });
  });

  it('gives the same list when the router picks the attention dataset', async () => {
    const built = build();
    built.data.plan.mockResolvedValue({ ok: true, plan: { topic: 'in_scope', shape: null, dataset: 'attention', params: {} } });
    built.data.read.mockResolvedValue({ kind: 'records', result: ATTENTION_RESULT, residents: [] });

    await built.service.startConversation(ADMIN, { content: 'Anything that cannot wait till tomorrow?' });

    expect(built.ai.text).not.toHaveBeenCalled();
    expect(savedReply(built)?.content).toBe(ATTENTION_REPLY);
  });

  it('tells a user without View morning brief why, instead of the parking line', async () => {
    const built = build();
    built.data.read.mockResolvedValue({ kind: 'forbidden', dataset: 'attention' });

    await built.service.startConversation(AUTHOR, { content: SCREENSHOT_QUESTION });

    expect(savedReply(built)?.content).toBe(
      "Hey, Pat.\n\nYou don't have access to the morning brief, so I can't list what needs attention today. An admin can add View morning brief to your role.",
    );
  });

  it('says a first failure plainly, with a retry and no support link', async () => {
    const built = build();
    built.data.read.mockResolvedValue({ kind: 'unavailable', reason: 'timeout', dataset: 'Needs Attention Today' });

    await built.service.startConversation(ADMIN, { content: SCREENSHOT_QUESTION });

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

    await built.service.sendMessage('conversation-1', ADMIN, { content: SCREENSHOT_QUESTION });

    const saved = savedReply(built);
    expect(saved?.content).toBe(
      "I still can't load today's list, so I won't guess at names or amounts. If this keeps happening, Icarus.Automation support can sort it out.[1]",
    );
    expect(saved?.sources).toEqual([expect.objectContaining({ url: 'https://icarusautomation.tech' })]);
    expect(saved?.lookupFailed).toBe(true);
  });

  it('offers the support website when the user asks for support, without a failure', async () => {
    const built = build();
    built.data.plan.mockResolvedValue({ ok: true, plan: { topic: 'in_scope', shape: null, dataset: null, params: null } });
    built.data.read.mockResolvedValue({ kind: 'no_records_needed', shape: null });

    await built.service.startConversation(ADMIN, { content: 'How do I contact support?' });

    expect(systemOf(built.ai.text)).toContain('Icarus.Automation › Website');
  });
});
