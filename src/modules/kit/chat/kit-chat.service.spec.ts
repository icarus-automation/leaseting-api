import { KitChatRole, KitDocumentFormat, KitDocumentStatus } from '@prisma/client';

import type { AiService } from '../../../core/ai/ai.service';
import type { PrismaService } from '../../../core/database/prisma.service';
import { runInTenantTransaction } from '../../../core/database/tenant-context';
import type { TenantPrismaService } from '../../../core/database/tenant-prisma.service';
import type { DataPlan } from '../data/data-plan';
import type { KitDataService } from '../data/kit-data.service';
import type { KitDocumentService } from '../documents/kit-document.service';
import { KitChatService } from './kit-chat.service';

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

  const tx = {
    kitConversation: {
      create: jest.fn().mockResolvedValue(conversation),
      update: jest.fn().mockResolvedValue(conversation),
    },
    kitMessage: {
      create: jest.fn().mockResolvedValue(assistantMessage),
      createMany: jest.fn().mockResolvedValue({ count: 2 }),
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

  const ai = { text: jest.fn().mockResolvedValue('Ordinary answer') };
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
  );

  return { service, tx, ai, data, documents, document };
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
        content: 'Ordinary answer',
        createdAt: NOW,
      },
    ]);

    const conversation = await service.startConversation(
      AUTHOR,
      'How do I record a partial payment?',
    );

    expect(conversation.messages.at(-1)).toMatchObject({ content: 'Ordinary answer' });
    expect(conversation.messages.at(-1)).not.toHaveProperty('document');
    expect(ai.text).toHaveBeenCalled();
    expect(data.read).toHaveBeenCalledWith(expect.objectContaining({ plan: chatPlan }));
    expect(documents.createPendingDocument).not.toHaveBeenCalled();
    expect(documents.generateDocument).not.toHaveBeenCalled();
  });
});
