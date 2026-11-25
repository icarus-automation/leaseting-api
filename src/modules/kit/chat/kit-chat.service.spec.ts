import { ForbiddenException } from '@nestjs/common';
import { KitChatRole, KitDocumentFormat, KitDocumentStatus } from '@prisma/client';

import type { AiService } from '../../../core/ai/ai.service';
import type { PrismaService } from '../../../core/database/prisma.service';
import { runInTenantTransaction } from '../../../core/database/tenant-context';
import type { TenantPrismaService } from '../../../core/database/tenant-prisma.service';
import type { DataPlan } from '../data/data-plan';
import type { KitDataService } from '../data/kit-data.service';
import type { KitDocumentService } from '../documents/kit-document.service';
import type { KitResidentsService } from '../residents/kit-residents.service';
import type { KitResident } from '../residents/resident-lookup';
import { mentionsAsText, writeMention } from '../residents/resident-mention.util';
import type { ResidentTarget, ResidentTargetRequest } from '../data/kit-data.service';
import { KitChatService } from './kit-chat.service';
import type { KitStreamEvent } from './kit-chat-stream';
import { propertyScopeServiceFor } from '../../../core/auth/property-scope.fixture';
import { fixtureResult, fixtureRow } from '../data/dataset-fixture';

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
  );

  return { service, tx, ai, data, documents, document, savedMessages, residents, tenantPrisma };
}

beforeEach(() => jest.clearAllMocks());

describe('KitChatService document routing', () => {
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
      (maria, ace) => `Create a notice of late payment for ${maria} and ${ace}`,
      [LAKEVIEW_MARIA, ACE],
    );

    const events: KitStreamEvent[] = [];
    await service.sendMessageStream('conversation-1', AUTHOR, body, (event) => events.push(event));
    await flushPromises();

    expect(built.residents.prepareAsk).toHaveBeenCalledWith(body.content, body.mentions);
    expect(data.plan).toHaveBeenCalledWith(
      expect.objectContaining({
        instruction: 'Create a notice of late payment for Maria Santos and Ace Gabriel Pasiliao',
        residents: [LAKEVIEW_MARIA, ACE],
      }),
    );

    const instructions = (documents.createPendingDocument.mock.calls as unknown as [unknown, { instruction: string }][]).map(
      ([, input]) => input.instruction,
    );
    expect(instructions).toEqual([
      `Create a notice of late payment for ${writeMention(LAKEVIEW_MARIA.name, LAKEVIEW_MARIA.id)} and Ace Gabriel Pasiliao`,
      `Create a notice of late payment for Maria Santos and ${writeMention(ACE.name, ACE.id)}`,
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

    await service.startConversation(AUTHOR, { content: 'Create a notice of late payment for Maria Santos' });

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
