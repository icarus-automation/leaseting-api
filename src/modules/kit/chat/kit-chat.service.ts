import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { KitChatRole, Prisma } from '@prisma/client';

import { AiService } from '../../../core/ai/ai.service';
import { ChatMessage } from '../../../core/ai/ai.types';
import { PrismaService } from '../../../core/database/prisma.service';
import { runInTenantTransaction } from '../../../core/database/tenant-context';
import { TenantPrismaService } from '../../../core/database/tenant-prisma.service';
import { buildDigest } from '../data/dataset-digest.util';
import type { DataPlan } from '../data/data-plan';
import { KitDataService, type KitReadOutcome } from '../data/kit-data.service';
import { CHAT_ROW_LIMIT } from '../data/row-limits.const';
import {
  CHAT_SYSTEM_PROMPT,
  OFF_TOPIC_REPLY,
  noMatchReply,
  recordsContext,
} from './kit-chat.prompt';
import {
  type DocumentCommand,
  detectExplicitFormat,
  parseDocumentCommand,
} from '../documents/document-command.util';
import {
  DOCUMENT_SELECT,
  KitDocumentResponse,
  KitDocumentService,
  PENDING_REPLY,
  toChatRole,
} from '../documents/kit-document.service';
import type { KitStreamEmit } from './kit-chat-stream';

const HISTORY_LIMIT = 20;

const CHAT_MAX_TOKENS = 600;
const CHAT_MAX_TOKENS_WITH_DATA = 1_400;
const CHAT_TIMEOUT_MS = 60_000;
const TITLE_MAX = 60;

const REFINEMENT_JOIN = ':';

const EMPTY_COMMAND_HINT =
  'Tell me what to build after /document. For example: /document a late-rent notice for unit 4B.';

type KitAskPlan =
  | { mode: 'chat'; outcome: KitReadOutcome }
  | { mode: 'document'; command: DocumentCommand; dataPlan?: DataPlan };

export interface KitConversationSummary {
  id: string;
  title: string;
  updatedAt: Date;
}

export interface KitChatMessageResponse {
  id: string;
  role: KitChatRole;
  content: string;
  createdAt: Date;
  document?: KitDocumentResponse | null;
}

export interface KitConversationDetail extends KitConversationSummary {
  messages: KitChatMessageResponse[];
}

export interface KitChatAuthor {
  id: string;
  name: string;
}

const MESSAGE_SELECT = {
  id: true,
  role: true,
  content: true,
  createdAt: true,
  document: { select: DOCUMENT_SELECT },
} as const;

@Injectable()
export class KitChatService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly prisma: PrismaService,
    private readonly ai: AiService,
    private readonly documents: KitDocumentService,
    private readonly data: KitDataService,
  ) {}

  async listConversations(userId: string): Promise<KitConversationSummary[]> {
    return this.tenantPrisma.client.kitConversation.findMany({
      where: { userId },
      orderBy: { updatedAt: 'desc' },
      select: { id: true, title: true, updatedAt: true },
    });
  }

  async getConversation(id: string, userId: string): Promise<KitConversationDetail> {
    const conversation = await this.tenantPrisma.client.kitConversation.findFirst({
      where: { id, userId },
      select: {
        id: true,
        title: true,
        updatedAt: true,
        messages: { orderBy: { createdAt: 'asc' }, select: MESSAGE_SELECT },
      },
    });
    if (!conversation) throw new NotFoundException('Conversation not found');
    return conversation;
  }

  async startConversation(author: KitChatAuthor, content: string): Promise<KitConversationDetail> {
    const organizationId = this.tenantPrisma.organizationId;
    const plan = await this.planAsk(organizationId, content, []);
    if (plan.mode === 'document') {
      return this.startWithDocument(author, content, plan.command, plan.dataPlan);
    }

    const reply = await this.answer(organizationId, content, [], plan.outcome);
    return this.saveStartedChat(author, content, reply);
  }

  async startConversationStream(
    author: KitChatAuthor,
    content: string,
    emit: KitStreamEmit,
    abortSignal?: AbortSignal,
  ): Promise<void> {
    const organizationId = this.tenantPrisma.organizationId;
    const plan = await this.planAsk(organizationId, content, []);
    if (plan.mode === 'document') {
      emit({ event: 'started', data: { status: 'started', mode: 'document' } });
      const conversation = await this.startWithDocument(author, content, plan.command, plan.dataPlan);
      emit({ event: 'done', data: { status: 'complete', conversation } });
      return;
    }

    emit({ event: 'started', data: { status: 'started', mode: 'chat' } });
    const reply = await this.generateReply(
      organizationId,
      content,
      [],
      plan.outcome,
      emit,
      abortSignal,
    );
    if (reply === null) return;
    const conversation = await this.saveStartedChat(author, content, reply);
    emit({ event: 'done', data: { status: 'complete', conversation } });
  }

  async sendMessage(
    conversationId: string,
    author: KitChatAuthor,
    content: string,
  ): Promise<KitChatMessageResponse> {
    const history = await this.historyFor(conversationId, author.id);
    const organizationId = this.tenantPrisma.organizationId;
    const plan = await this.planAsk(organizationId, content, history);
    if (plan.mode === 'document') {
      return this.sendWithDocument(
        conversationId,
        author,
        content,
        plan.command,
        history,
        plan.dataPlan,
      );
    }

    const reply = await this.answer(organizationId, content, history, plan.outcome);
    return this.saveSentMessage(conversationId, content, reply);
  }

  async sendMessageStream(
    conversationId: string,
    author: KitChatAuthor,
    content: string,
    emit: KitStreamEmit,
    abortSignal?: AbortSignal,
  ): Promise<void> {
    const history = await this.historyFor(conversationId, author.id);
    const organizationId = this.tenantPrisma.organizationId;
    const plan = await this.planAsk(organizationId, content, history);
    if (plan.mode === 'document') {
      emit({
        event: 'started',
        data: { status: 'started', mode: 'document', conversationId },
      });
      const message = await this.sendWithDocument(
        conversationId,
        author,
        content,
        plan.command,
        history,
        plan.dataPlan,
      );
      emit({ event: 'done', data: { status: 'complete', message } });
      return;
    }

    emit({ event: 'started', data: { status: 'started', mode: 'chat', conversationId } });
    const reply = await this.generateReply(
      organizationId,
      content,
      history,
      plan.outcome,
      emit,
      abortSignal,
    );
    if (reply === null) return;
    const message = await this.saveSentMessage(conversationId, content, reply);
    emit({ event: 'done', data: { status: 'complete', message } });
  }

  async refineDocument(
    documentId: string,
    author: KitChatAuthor,
    refinement: string,
  ): Promise<KitChatMessageResponse> {
    const organizationId = this.tenantPrisma.organizationId;
    const source = await this.documents.getDocumentSource(documentId, organizationId, author.id);

    const content = `/document ${source.instruction} ${REFINEMENT_JOIN} ${refinement.trim()}`;
    const command = parseDocumentCommand(content);
    if (!command) throw new BadRequestException(EMPTY_COMMAND_HINT);

    return this.sendWithDocument(
      source.conversationId,
      author,
      content,
      command,
      await this.historyFor(source.conversationId, author.id),
    );
  }

  async deleteConversation(id: string, userId: string): Promise<void> {
    const { count } = await this.tenantPrisma.client.kitConversation.deleteMany({
      where: { id, userId },
    });
    if (count === 0) throw new NotFoundException('Conversation not found');
  }

  private async planAsk(
    organizationId: string,
    content: string,
    history: ChatMessage[],
  ): Promise<KitAskPlan> {
    const command = parseDocumentCommand(content);
    if (command) return { mode: 'document', command };

    const routed = await this.data.plan({ organizationId, instruction: content, history });
    if (!routed.ok) {
      return { mode: 'chat', outcome: { kind: 'unavailable', reason: routed.reason } };
    }

    if (routed.plan.topic === 'in_scope' && routed.plan.shape) {
      return {
        mode: 'document',
        command: {
          instruction: content.trim(),
          explicitFormat: detectExplicitFormat(content),
        },
        dataPlan: routed.plan,
      };
    }

    const outcome = await this.data.read({
      organizationId,
      instruction: content,
      history,
      limit: CHAT_ROW_LIMIT,
      plan: routed.plan,
    });
    return { mode: 'chat', outcome };
  }

  private async answer(
    organizationId: string,
    content: string,
    history: ChatMessage[],
    outcome: KitReadOutcome,
  ): Promise<string> {
    if (outcome.kind === 'off_topic') return OFF_TOPIC_REPLY;
    if (outcome.kind === 'no_match') return noMatchReply(outcome.search);

    const context =
      outcome.kind === 'records' ? recordsContext(buildDigest(outcome.result)) : undefined;

    return this.ai.text({
      role: 'chat',
      organizationId,
      system: context ? `${CHAT_SYSTEM_PROMPT}\n\n${context}` : CHAT_SYSTEM_PROMPT,
      messages: [...history, { role: 'user', content }],
      maxOutputTokens: context ? CHAT_MAX_TOKENS_WITH_DATA : CHAT_MAX_TOKENS,
      timeoutMs: CHAT_TIMEOUT_MS,
    });
  }

  private async generateReply(
    organizationId: string,
    content: string,
    history: ChatMessage[],
    outcome: KitReadOutcome,
    emit: KitStreamEmit,
    abortSignal?: AbortSignal,
  ): Promise<string | null> {
    try {
      const reply = await this.answerStream(
        organizationId,
        content,
        history,
        outcome,
        emit,
        abortSignal,
      );
      return abortSignal?.aborted ? null : reply;
    } catch (error) {
      if (abortSignal?.aborted) return null;
      throw error;
    }
  }

  private async answerStream(
    organizationId: string,
    content: string,
    history: ChatMessage[],
    outcome: KitReadOutcome,
    emit: KitStreamEmit,
    abortSignal?: AbortSignal,
  ): Promise<string> {
    if (outcome.kind === 'off_topic') {
      emit({ event: 'delta', data: { text: OFF_TOPIC_REPLY } });
      return OFF_TOPIC_REPLY;
    }
    if (outcome.kind === 'no_match') {
      const reply = noMatchReply(outcome.search);
      emit({ event: 'delta', data: { text: reply } });
      return reply;
    }

    const context =
      outcome.kind === 'records' ? recordsContext(buildDigest(outcome.result)) : undefined;

    return this.ai.streamText(
      {
        role: 'chat',
        organizationId,
        system: context ? `${CHAT_SYSTEM_PROMPT}\n\n${context}` : CHAT_SYSTEM_PROMPT,
        messages: [...history, { role: 'user', content }],
        maxOutputTokens: context ? CHAT_MAX_TOKENS_WITH_DATA : CHAT_MAX_TOKENS,
        timeoutMs: CHAT_TIMEOUT_MS,
        abortSignal,
      },
      (text) => emit({ event: 'delta', data: { text } }),
    );
  }

  private saveStartedChat(
    author: KitChatAuthor,
    content: string,
    reply: string,
  ): Promise<KitConversationDetail> {
    const organizationId = this.tenantPrisma.organizationId;
    return runInTenantTransaction(this.prisma, organizationId, async (tx) => {
      const conversation = await this.createConversation(tx, organizationId, author.id, content);
      await tx.kitMessage.createMany({
        data: [
          { organizationId, conversationId: conversation.id, role: KitChatRole.USER, content },
          { organizationId, conversationId: conversation.id, role: KitChatRole.ASSISTANT, content: reply },
        ],
      });
      const messages = await tx.kitMessage.findMany({
        where: { conversationId: conversation.id },
        orderBy: { createdAt: 'asc' },
        select: MESSAGE_SELECT,
      });
      return { ...conversation, messages };
    });
  }

  private saveSentMessage(
    conversationId: string,
    content: string,
    reply: string,
  ): Promise<KitChatMessageResponse> {
    const organizationId = this.tenantPrisma.organizationId;
    return runInTenantTransaction(this.prisma, organizationId, async (tx) => {
      await tx.kitMessage.create({
        data: { organizationId, conversationId, role: KitChatRole.USER, content },
      });
      const assistant = await tx.kitMessage.create({
        data: { organizationId, conversationId, role: KitChatRole.ASSISTANT, content: reply },
        select: MESSAGE_SELECT,
      });
      await this.touch(tx, conversationId);
      return assistant;
    });
  }

  private async startWithDocument(
    author: KitChatAuthor,
    content: string,
    command: DocumentCommand,
    dataPlan?: DataPlan,
  ): Promise<KitConversationDetail> {
    assertInstruction(command);
    const organizationId = this.tenantPrisma.organizationId;

    const created = await runInTenantTransaction(this.prisma, organizationId, async (tx) => {
      const conversation = await this.createConversation(tx, organizationId, author.id, command.instruction);
      await tx.kitMessage.create({
        data: { organizationId, conversationId: conversation.id, role: KitChatRole.USER, content },
      });
      const assistant = await this.createPendingTurn(tx, organizationId, conversation.id, command);
      return { conversation, assistant };
    });

    this.startGeneration(organizationId, author, created.assistant, command, [], dataPlan);

    const messages = await this.tenantPrisma.client.kitMessage.findMany({
      where: { conversationId: created.conversation.id },
      orderBy: { createdAt: 'asc' },
      select: MESSAGE_SELECT,
    });
    return { ...created.conversation, messages };
  }

  private async sendWithDocument(
    conversationId: string,
    author: KitChatAuthor,
    content: string,
    command: DocumentCommand,
    history: ChatMessage[],
    dataPlan?: DataPlan,
  ): Promise<KitChatMessageResponse> {
    assertInstruction(command);
    const organizationId = this.tenantPrisma.organizationId;

    const assistant = await runInTenantTransaction(this.prisma, organizationId, async (tx) => {
      await tx.kitMessage.create({
        data: { organizationId, conversationId, role: KitChatRole.USER, content },
      });
      const created = await this.createPendingTurn(tx, organizationId, conversationId, command);
      await this.touch(tx, conversationId);
      return created;
    });

    this.startGeneration(organizationId, author, assistant, command, history, dataPlan);
    return assistant;
  }

  private async createPendingTurn(
    tx: Prisma.TransactionClient,
    organizationId: string,
    conversationId: string,
    command: DocumentCommand,
  ): Promise<KitChatMessageResponse> {
    const message = await tx.kitMessage.create({
      data: {
        organizationId,
        conversationId,
        role: KitChatRole.ASSISTANT,
        content: PENDING_REPLY,
      },
      select: { id: true, role: true, content: true, createdAt: true },
    });
    const document = await this.documents.createPendingDocument(tx, {
      organizationId,
      messageId: message.id,
      instruction: command.instruction,
    });
    return { ...message, document };
  }

  private startGeneration(
    organizationId: string,
    author: KitChatAuthor,
    assistant: KitChatMessageResponse,
    command: DocumentCommand,
    history: ChatMessage[],
    dataPlan?: DataPlan,
  ): void {
    const documentId = assistant.document?.id;
    if (!documentId) return;

    void this.documents.generateDocument({
      documentId,
      organizationId,
      userId: author.id,
      messageId: assistant.id,
      instruction: command.instruction,
      explicitFormat: command.explicitFormat,
      history,
      plan: dataPlan,
      preparedBy: author.name,
    });
  }

  private createConversation(
    tx: Prisma.TransactionClient,
    organizationId: string,
    userId: string,
    title: string,
  ) {
    return tx.kitConversation.create({
      data: { organizationId, userId, title: toTitle(title) },
      select: { id: true, title: true, updatedAt: true },
    });
  }

  private async historyFor(conversationId: string, userId: string): Promise<ChatMessage[]> {
    const conversation = await this.tenantPrisma.client.kitConversation.findFirst({
      where: { id: conversationId, userId },
      select: {
        messages: {
          orderBy: { createdAt: 'desc' },
          take: HISTORY_LIMIT,
          select: { role: true, content: true },
        },
      },
    });
    if (!conversation) throw new NotFoundException('Conversation not found');

    return conversation.messages
      .reverse()
      .map((message) => ({ role: toChatRole(message.role), content: message.content }));
  }

  private touch(tx: Prisma.TransactionClient, conversationId: string) {
    return tx.kitConversation.update({
      where: { id: conversationId },
      data: { updatedAt: new Date() },
    });
  }
}

function assertInstruction(command: DocumentCommand): void {
  if (!command.instruction) throw new BadRequestException(EMPTY_COMMAND_HINT);
}

function toTitle(content: string): string {
  const flat = content.trim().replace(/\s+/g, ' ');
  return flat.length <= TITLE_MAX ? flat : `${flat.slice(0, TITLE_MAX - 1).trimEnd()}…`;
}
