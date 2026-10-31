import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { KitChatRole, Prisma } from '@prisma/client';

import { AiService } from '../../../core/ai/ai.service';
import { ChatMessage } from '../../../core/ai/ai.types';
import { PropertyScopeService } from '../../../core/auth/property-scope.service';
import { PrismaService } from '../../../core/database/prisma.service';
import { runInTenantTransaction } from '../../../core/database/tenant-context';
import { TenantPrismaService } from '../../../core/database/tenant-prisma.service';
import { buildDigest } from '../data/dataset-digest.util';
import type { DataPlan } from '../data/data-plan';
import { KitDataService, type KitReadOutcome } from '../data/kit-data.service';
import { CHAT_ROW_LIMIT } from '../data/row-limits.const';
import { CHAT_SYSTEM_PROMPT, recordsContext } from './kit-chat.prompt';
import {
  type KnownDataIntent,
  type ReplyLanguage,
  knownDataAsk,
  knownStaticReply,
  noMatchReply,
  offTopicReply,
  openingGreeting,
  renderKnownDataReply,
  replyLanguage,
  unavailableReply,
} from './kit-known-ask';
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
  | { mode: 'chat'; outcome: KitReadOutcome; intent?: KnownDataIntent; language: ReplyLanguage }
  | { mode: 'reply'; reply: string }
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
    private readonly propertyScope: PropertyScopeService,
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
      return this.startWithDocument(
        author,
        content,
        plan.command,
        plan.dataPlan,
        openingGreeting(author.name),
      );
    }

    const answer =
      plan.mode === 'reply'
        ? plan.reply
        : await this.answer(
            organizationId,
            content,
            [],
            plan.outcome,
            plan.language,
            plan.intent,
          );
    const reply = `${openingGreeting(author.name)}${answer}`;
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
      const conversation = await this.startWithDocument(
        author,
        content,
        plan.command,
        plan.dataPlan,
        openingGreeting(author.name),
      );
      emit({ event: 'done', data: { status: 'complete', conversation } });
      return;
    }

    emit({ event: 'started', data: { status: 'started', mode: 'chat' } });
    const greeting = openingGreeting(author.name);
    emit({ event: 'delta', data: { text: greeting } });
    const answer =
      plan.mode === 'reply'
        ? this.emitReply(plan.reply, emit)
        : await this.generateReply(
            organizationId,
            content,
            [],
            plan.outcome,
            plan.language,
            emit,
            abortSignal,
            plan.intent,
          );
    if (answer === null || abortSignal?.aborted) return;
    const reply = `${greeting}${answer}`;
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

    const reply =
      plan.mode === 'reply'
        ? plan.reply
        : await this.answer(
            organizationId,
            content,
            history,
            plan.outcome,
            plan.language,
            plan.intent,
          );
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
    const reply =
      plan.mode === 'reply'
        ? this.emitReply(plan.reply, emit)
        : await this.generateReply(
            organizationId,
            content,
            history,
            plan.outcome,
            plan.language,
            emit,
            abortSignal,
            plan.intent,
          );
    if (reply === null || abortSignal?.aborted) return;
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

    const staticReply = knownStaticReply(content);
    if (staticReply) return { mode: 'reply', reply: staticReply };

    const propertyScope = await this.propertyScope.resolve();
    const known = knownDataAsk(content, history);
    if (known) {
      const outcome = await this.data.read({
        organizationId,
        instruction: content,
        history,
        limit: CHAT_ROW_LIMIT,
        plan: known.plan,
        propertyScope,
      });
      return {
        mode: 'chat',
        outcome,
        intent: known.intent,
        language: known.language,
      };
    }

    const routed = await this.data.plan({ organizationId, instruction: content, history });
    if (!routed.ok) {
      return {
        mode: 'chat',
        outcome: { kind: 'unavailable', reason: routed.reason },
        language: replyLanguage(content),
      };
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
      propertyScope,
    });
    return { mode: 'chat', outcome, language: replyLanguage(content) };
  }

  private async answer(
    organizationId: string,
    content: string,
    history: ChatMessage[],
    outcome: KitReadOutcome,
    language: ReplyLanguage,
    intent?: KnownDataIntent,
  ): Promise<string> {
    if (outcome.kind === 'off_topic') return offTopicReply(language);
    if (outcome.kind === 'no_match') return noMatchReply(outcome.search, language);
    if (outcome.kind === 'unavailable') return unavailableReply(language);
    if (outcome.kind === 'records' && intent) {
      return renderKnownDataReply(intent, outcome.result, language);
    }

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
    language: ReplyLanguage,
    emit: KitStreamEmit,
    abortSignal?: AbortSignal,
    intent?: KnownDataIntent,
  ): Promise<string | null> {
    try {
      const reply = await this.answerStream(
        organizationId,
        content,
        history,
        outcome,
        language,
        emit,
        abortSignal,
        intent,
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
    language: ReplyLanguage,
    emit: KitStreamEmit,
    abortSignal?: AbortSignal,
    intent?: KnownDataIntent,
  ): Promise<string> {
    if (outcome.kind === 'off_topic') return this.emitReply(offTopicReply(language), emit);
    if (outcome.kind === 'no_match') {
      return this.emitReply(noMatchReply(outcome.search, language), emit);
    }
    if (outcome.kind === 'unavailable') return this.emitReply(unavailableReply(language), emit);
    if (outcome.kind === 'records' && intent) {
      return this.emitReply(renderKnownDataReply(intent, outcome.result, language), emit);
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
  
  private emitReply(reply: string, emit: KitStreamEmit): string {
    emit({ event: 'delta', data: { text: reply } });
    return reply;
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
    replyPrefix = '',
  ): Promise<KitConversationDetail> {
    assertInstruction(command);
    const organizationId = this.tenantPrisma.organizationId;

    const created = await runInTenantTransaction(this.prisma, organizationId, async (tx) => {
      const conversation = await this.createConversation(tx, organizationId, author.id, command.instruction);
      await tx.kitMessage.create({
        data: { organizationId, conversationId: conversation.id, role: KitChatRole.USER, content },
      });
      const assistant = await this.createPendingTurn(
        tx,
        organizationId,
        conversation.id,
        command,
        replyPrefix,
      );
      return { conversation, assistant };
    });

    this.startGeneration(
      organizationId,
      author,
      created.assistant,
      command,
      [],
      dataPlan,
      replyPrefix,
    );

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
    replyPrefix = '',
  ): Promise<KitChatMessageResponse> {
    const message = await tx.kitMessage.create({
      data: {
        organizationId,
        conversationId,
        role: KitChatRole.ASSISTANT,
        content: `${replyPrefix}${PENDING_REPLY}`,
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
    replyPrefix = '',
  ): void {
    const documentId = assistant.document?.id;
    if (!documentId) return;

    // The scope is resolved (and cached) for this request before any reply; the
    // document renders after the response, so it carries the value with it.
    void this.propertyScope.resolve().then((propertyScope) =>
      this.documents.generateDocument({
        documentId,
        organizationId,
        propertyScope,
        userId: author.id,
        messageId: assistant.id,
        instruction: command.instruction,
        explicitFormat: command.explicitFormat,
        history,
        plan: dataPlan,
        preparedBy: author.name,
        replyPrefix,
      }),
    );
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
