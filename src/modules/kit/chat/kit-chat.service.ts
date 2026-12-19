import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { KitChatRole, KitDocumentFormat, Prisma } from '@prisma/client';

import { manilaDateOnly } from '../../../common/utils/date.util';
import { type AiLoopStatus, AiService } from '../../../core/ai/ai.service';
import type { Permission } from '../../../core/auth/permissions';
import { ChatMessage } from '../../../core/ai/ai.types';
import { PropertyScopeService } from '../../../core/auth/property-scope.service';
import { PrismaService } from '../../../core/database/prisma.service';
import { runInTenantTransaction } from '../../../core/database/tenant-context';
import { TenantPrismaService } from '../../../core/database/tenant-prisma.service';
import { canReadDataset } from '../data/dataset-catalog';
import type { DataPlan } from '../data/data-plan';
import type { KitEntity } from '../data/kit-entity';
import { KitDataService, accessDeniedReply, type KitReadOutcome, type ResidentTarget } from '../data/kit-data.service';
import {
  type DocumentCommand,
  detectExplicitFormat,
  parseDocumentCommand,
  requestsFile,
} from '../documents/document-command.util';
import {
  DOCUMENT_SELECT,
  KitDocumentResponse,
  KitDocumentService,
  PENDING_REPLY,
  toChatRole,
} from '../documents/kit-document.service';
import type { DocsSection } from '../docs/docs-library.util';
import { KitDocsService } from '../docs/kit-docs.service';
import { type KitAsk, KitResidentsService } from '../residents/kit-residents.service';
import type { KitResident } from '../residents/resident-lookup';
import { keepOnlyMention, mentionedResidentIds, mentionsAsText } from '../residents/resident-mention.util';
import { type KitAppPage, appPagesFor } from './kit-app-pages';
import type { KitMessageDTO } from './kit-chat.dto';
import {
  CHAT_SYSTEM_PROMPT,
  guideContext,
  lookupContext,
  replyLanguageContext,
  residentsContext,
  sourcesContext,
} from './kit-chat.prompt';
import {
  type KitReply,
  type KitSource,
  citableSources,
  citeReply,
  readSources,
  withoutCitations,
} from './kit-citation.util';
import {
  type ReplyLanguage,
  SUPPORT_AFTER_FAILURES,
  ambiguousReply,
  asksForSupport,
  knownStaticReply,
  noMatchReply,
  offTopicReply,
  openingGreeting,
  replyLanguage,
  unavailableReply,
} from './kit-known-ask';
import type { KitStreamEmit } from './kit-chat-stream';
import { statusEmitter } from './kit-status.util';
import { readEntities, turnEntities } from './kit-entities.util';
import {
  KIT_MAX_STEPS,
  type KitToolLog,
  describeCalls,
  kitTools,
  newToolLog,
  stopOnFailedRead,
} from './kit-tools';

const HISTORY_LIMIT = 20;

/**
 * The whole chat turn: every lookup step and the reply. Thinking models take
 * a while per step, so this is generous, but a stuck call still ends.
 */
const CHAT_TIMEOUT_MS = 180_000;
const TITLE_MAX = 60;

/** What the user typed, mentions read as names. Their tokens do not count against it. */
export const MESSAGE_TEXT_MAX = 2_000;

const REFINEMENT_JOIN = ':';

const EMPTY_COMMAND_HINT =
  'Tell me what to build after /document. For example: /document a late-rent notice for unit 4B.';

type DocumentAskPlan = {
  mode: 'document';
  command: DocumentCommand;
  dataPlan?: DataPlan;
  /** Who the document is about, by id. */
  residents: KitResident[];
  /** A letter to several picked tenants: each gets a file of their own. */
  perResident: boolean;
};

/** How a turn stands on failed lookups and support. */
interface TurnSupport {
  /** True when this turn's lookup failed. Saved on the reply, so later turns can count it. */
  lookupFailed: boolean;
  /** Whether the Icarus.Automation website is among this turn's sources. */
  support: boolean;
}

type ReplyAskPlan = { mode: 'reply'; reply: string } & TurnSupport;

/** A turn Kit answers itself, looking up what it needs with its tools. */
type ChatAskPlan = { mode: 'chat'; language: ReplyLanguage };

/** A reply that needs no lookup and offers no support link. */
function plainReply(reply: string): ReplyAskPlan {
  return { mode: 'reply', reply, lookupFailed: false, support: false };
}

type KitAskPlan = ChatAskPlan | ReplyAskPlan | DocumentAskPlan;

/** A turn's reply before its citations settle, with what it may cite and link. */
interface TurnReply extends TurnSupport {
  text: string;
  /** Guide sections read this turn. Their numbers come first in SOURCES. */
  guide?: DocsSection[];
  /** What this turn's reads returned. Chips come only from these. */
  reads: readonly KitReadOutcome[];
}

/** One file to build: what to write and the tenants it is about. */
interface DocumentJob {
  command: DocumentCommand;
  residents: KitResident[];
  perResident: boolean;
}

/** The conversation so far, as the model reads it. */
interface KitHistory {
  messages: ChatMessage[];
  /** Tenants mentioned in earlier user messages. */
  residentIds: string[];
  /** Replies in this conversation that told the user a lookup failed. */
  lookupFailures: number;
}

/** One chat turn for Kit to answer with its tools. */
interface ChatTurn {
  organizationId: string;
  ask: KitAsk;
  history: KitHistory;
  author: KitChatAuthor;
  language: ReplyLanguage;
}

const NO_HISTORY: KitHistory = { messages: [], residentIds: [], lookupFailures: 0 };

export interface KitConversationSummary {
  id: string;
  title: string;
  updatedAt: Date;
}

export interface KitChatMessageResponse {
  id: string;
  role: KitChatRole;
  content: string;
  /** What an assistant reply cites; its `[n]` markers point into this list. */
  sources: KitSource[];
  /** Records the reply's reads returned, for the client to show as chips. Empty for none. */
  entities: KitEntity[];
  createdAt: Date;
  document?: KitDocumentResponse | null;
}

export interface KitConversationDetail extends KitConversationSummary {
  messages: KitChatMessageResponse[];
}

export interface KitChatAuthor {
  id: string;
  name: string;
  /** The asker's permissions in this organization. Kit links only the app pages they open. */
  permissions?: readonly Permission[];
}

const MESSAGE_SELECT = {
  id: true,
  role: true,
  content: true,
  sources: true,
  entities: true,
  createdAt: true,
  document: { select: DOCUMENT_SELECT },
} as const;

type StoredMessage = Omit<KitChatMessageResponse, 'sources' | 'entities'> & {
  sources?: Prisma.JsonValue;
  entities?: Prisma.JsonValue;
};

/** A reply ready to save: its settled text and sources, and the records its reads returned. */
type SettledReply = KitReply & { entities: KitEntity[]; lookupFailed: boolean };

@Injectable()
export class KitChatService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly prisma: PrismaService,
    private readonly ai: AiService,
    private readonly documents: KitDocumentService,
    private readonly data: KitDataService,
    private readonly propertyScope: PropertyScopeService,
    private readonly residents: KitResidentsService,
    private readonly docs: KitDocsService,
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
    return { ...conversation, messages: conversation.messages.map(toMessageResponse) };
  }

  async startConversation(author: KitChatAuthor, body: KitMessageDTO): Promise<KitConversationDetail> {
    const ask = await this.prepareUserAsk(body);
    const organizationId = this.tenantPrisma.organizationId;
    const plan = await this.planAsk(organizationId, ask, NO_HISTORY, author.permissions);
    const greeting = openingGreeting(author.name);
    if (plan.mode === 'document') return this.startWithDocument(author, ask, plan, NO_HISTORY, greeting);

    const reply =
      plan.mode === 'reply'
        ? fixedReply(plan)
        : await this.answer({ organizationId, ask, history: NO_HISTORY, author, language: plan.language });
    return this.saveStartedChat(author, ask, settle({ ...reply, text: `${greeting}${reply.text}` }, author));
  }

  async startConversationStream(
    author: KitChatAuthor,
    body: KitMessageDTO,
    emit: KitStreamEmit,
    abortSignal?: AbortSignal,
  ): Promise<void> {
    const ask = await this.prepareUserAsk(body);
    const organizationId = this.tenantPrisma.organizationId;
    const plan = await this.planAsk(organizationId, ask, NO_HISTORY, author.permissions);
    const greeting = openingGreeting(author.name);
    if (plan.mode === 'document') {
      emit({ event: 'started', data: { status: 'started', mode: 'document' } });
      const conversation = await this.startWithDocument(author, ask, plan, NO_HISTORY, greeting);
      emit({ event: 'done', data: { status: 'complete', conversation } });
      return;
    }

    emit({ event: 'started', data: { status: 'started', mode: 'chat' } });
    emit({ event: 'delta', data: { text: greeting, opening: true } });
    const reply =
      plan.mode === 'reply'
        ? this.emitReply(plan, emit)
        : await this.streamReply(
            { organizationId, ask, history: NO_HISTORY, author, language: plan.language },
            emit,
            abortSignal,
          );
    if (reply === null || abortSignal?.aborted) return;
    const conversation = await this.saveStartedChat(
      author,
      ask,
      settle({ ...reply, text: `${greeting}${reply.text}` }, author),
    );
    emit({ event: 'done', data: { status: 'complete', conversation } });
  }

  async sendMessage(
    conversationId: string,
    author: KitChatAuthor,
    body: KitMessageDTO,
  ): Promise<KitChatMessageResponse> {
    const ask = await this.prepareUserAsk(body);
    const history = await this.historyFor(conversationId, author.id);
    const organizationId = this.tenantPrisma.organizationId;
    const plan = await this.planAsk(organizationId, ask, history, author.permissions);
    if (plan.mode === 'document') {
      const [first] = await this.sendWithDocument(conversationId, author, ask, plan, history);
      return first;
    }

    const reply =
      plan.mode === 'reply'
        ? fixedReply(plan)
        : await this.answer({ organizationId, ask, history, author, language: plan.language });
    return this.saveSentMessage(conversationId, ask, settle(reply, author));
  }

  async sendMessageStream(
    conversationId: string,
    author: KitChatAuthor,
    body: KitMessageDTO,
    emit: KitStreamEmit,
    abortSignal?: AbortSignal,
  ): Promise<void> {
    const ask = await this.prepareUserAsk(body);
    const history = await this.historyFor(conversationId, author.id);
    const organizationId = this.tenantPrisma.organizationId;
    const plan = await this.planAsk(organizationId, ask, history, author.permissions);
    if (plan.mode === 'document') {
      emit({
        event: 'started',
        data: { status: 'started', mode: 'document', conversationId },
      });
      const messages = await this.sendWithDocument(conversationId, author, ask, plan, history);
      emit({ event: 'done', data: { status: 'complete', message: messages[0], messages } });
      return;
    }

    emit({ event: 'started', data: { status: 'started', mode: 'chat', conversationId } });
    const reply =
      plan.mode === 'reply'
        ? this.emitReply(plan, emit)
        : await this.streamReply(
            { organizationId, ask, history, author, language: plan.language },
            emit,
            abortSignal,
          );
    if (reply === null || abortSignal?.aborted) return;
    const message = await this.saveSentMessage(conversationId, ask, settle(reply, author));
    emit({ event: 'done', data: { status: 'complete', message, messages: [message] } });
  }

  /**
   * Builds a document again with the user's change. Its tenants come back from
   * the stored instruction by id, and are checked against the asker's scope
   * again: a tenant archived since cannot be written to.
   */
  async refineDocument(
    documentId: string,
    author: KitChatAuthor,
    refinement: string,
  ): Promise<KitChatMessageResponse> {
    const organizationId = this.tenantPrisma.organizationId;
    const source = await this.documents.getDocumentSource(documentId, organizationId, author.id);

    const content = `/document ${source.instruction} ${REFINEMENT_JOIN} ${refinement.trim()}`;
    const ask = await this.residents.prepareAsk(content, mentionedResidentIds(content));
    const command = parseDocumentCommand(ask.content);
    if (!command) throw new BadRequestException(EMPTY_COMMAND_HINT);

    const history = await this.historyFor(source.conversationId, author.id);
    const plan = await this.planDocument(organizationId, ask, history, command, author.permissions);
    if (plan.mode === 'reply') {
      return this.saveSentMessage(source.conversationId, ask, settle(fixedReply(plan), author));
    }

    const [first] = await this.sendWithDocument(source.conversationId, author, ask, plan, history);
    return first;
  }

  async deleteConversation(id: string, userId: string): Promise<void> {
    const { count } = await this.tenantPrisma.client.kitConversation.deleteMany({
      where: { id, userId },
    });
    if (count === 0) throw new NotFoundException('Conversation not found');
  }

  /** Checks the mentions and the length of a message the user typed. */
  private async prepareUserAsk(body: KitMessageDTO): Promise<KitAsk> {
    const ask = await this.residents.prepareAsk(body.content, body.mentions);
    if (ask.text.length > MESSAGE_TEXT_MAX) {
      throw new BadRequestException(
        `Keep your message under ${MESSAGE_TEXT_MAX.toLocaleString('en-US')} characters.`,
      );
    }
    return ask;
  }

  /**
   * How a turn is answered. A /document command, or a request for a file
   * about their records, builds a file. Who made Kit gets its fixed answer.
   * Everything else is Kit's to answer, looking up what it needs.
   */
  private async planAsk(
    organizationId: string,
    ask: KitAsk,
    history: KitHistory,
    permissions?: readonly Permission[],
  ): Promise<KitAskPlan> {
    const command = parseDocumentCommand(ask.content);
    if (command) return this.planDocument(organizationId, ask, history, command, permissions);

    // Who made Kit, or which model it runs on: the answer cites Icarus.Automation as [1].
    const staticReply = knownStaticReply(ask.text);
    if (staticReply) return { mode: 'reply', reply: staticReply, lookupFailed: false, support: true };

    const language = replyLanguage(ask.text);
    if (requestsFile(ask.text)) {
      const routed = await this.data.plan({
        organizationId,
        instruction: ask.text,
        history: history.messages,
        residents: ask.residents,
      });
      if (routed.ok && routed.plan.topic === 'in_scope') {
        const fileCommand = { instruction: ask.content.trim(), explicitFormat: detectExplicitFormat(ask.text) };
        return this.planDocument(organizationId, ask, history, fileCommand, permissions, routed.plan);
      }
      if (routed.ok && routed.plan.topic === 'off_topic') return plainReply(offTopicReply(language));
      // A file about how to use the app, or a router that could not tell: Kit answers in chat.
    }

    return { mode: 'chat', language };
  }

  /**
   * Settles who a document is about before its turn is saved, so a typed name
   * that fits several tenants gets a question back instead of a failed file.
   */
  private async planDocument(
    organizationId: string,
    ask: KitAsk,
    history: KitHistory,
    command: DocumentCommand,
    permissions: readonly Permission[] | undefined,
    routedPlan?: DataPlan,
  ): Promise<ReplyAskPlan | DocumentAskPlan> {
    const dataPlan = routedPlan ?? (await this.routeDocument(organizationId, ask, history, command));
    if (!canReadDataset(dataPlan?.dataset, permissions)) {
      return plainReply(accessDeniedReply(dataPlan?.dataset));
    }
    const target: ResidentTarget = dataPlan
      ? await this.data.targetResidents(dataPlan, {
          organizationId,
          propertyScope: await this.propertyScope.resolve(),
          residents: ask.residents,
          recentResidentIds: history.residentIds,
        })
      : { kind: 'residents', residents: ask.residents };

    const language = replyLanguage(ask.text);
    switch (target.kind) {
      case 'no_match':
        return plainReply(noMatchReply(target.search, language));
      case 'ambiguous':
        return plainReply(ambiguousReply(target.search, target.candidates, language));
      case 'unavailable': {
        const failures = history.lookupFailures + 1;
        return {
          mode: 'reply',
          reply: unavailableReply(language, { failures }),
          lookupFailed: true,
          support: failures >= SUPPORT_AFTER_FAILURES,
        };
      }
      case 'residents': {
        const isList = dataPlan?.shape === 'list' || command.explicitFormat === KitDocumentFormat.XLSX;
        return {
          mode: 'document',
          command,
          dataPlan,
          residents: target.residents,
          perResident: !isList && target.residents.length > 1,
        };
      }
    }
  }

  /** A /document command is routed now too: its shape decides whether picked tenants get a file each. */
  private async routeDocument(
    organizationId: string,
    ask: KitAsk,
    history: KitHistory,
    command: DocumentCommand,
  ): Promise<DataPlan | undefined> {
    const routed = await this.data.plan({
      organizationId,
      instruction: mentionsAsText(command.instruction),
      history: history.messages,
      residents: ask.residents,
    });
    return routed.ok ? routed.plan : undefined;
  }

  private answer(turn: ChatTurn): Promise<TurnReply> {
    return this.answerWithTools(turn, () => undefined);
  }

  private async streamReply(
    turn: ChatTurn,
    emit: KitStreamEmit,
    abortSignal?: AbortSignal,
  ): Promise<TurnReply | null> {
    try {
      const reply = await this.answerWithTools(
        turn,
        (text) => emit({ event: 'delta', data: { text } }),
        abortSignal,
        statusEmitter((status) => emit({ event: 'status', data: status })),
      );
      return abortSignal?.aborted ? null : reply;
    } catch (error) {
      if (abortSignal?.aborted) return null;
      throw error;
    }
  }

  /**
   * Kit answers with its read-only tools: it looks up what the turn needs,
   * step by step, then writes from what came back. Every read goes through
   * KitDataService within the asker's permissions and property limits. A read
   * that fails ends the turn on the plain failure line, never on a guess.
   */
  private async answerWithTools(
    turn: ChatTurn,
    onDelta: (text: string) => void,
    abortSignal?: AbortSignal,
    onStatus?: (status: AiLoopStatus) => void,
  ): Promise<TurnReply> {
    const { organizationId, ask, history, author, language } = turn;
    const log = newToolLog();
    const support = asksForSupport(ask.text);
    const tools = kitTools(
      { data: this.data, docs: this.docs },
      {
        organizationId,
        history: history.messages,
        propertyScope: await this.propertyScope.resolve(),
        permissions: author.permissions,
        residents: ask.residents,
        recentResidentIds: history.residentIds,
        language,
      },
      log,
    );
    const instructions = (): string => chatInstructions(ask, language, log, pagesOf(author), support);

    const { text } = await this.ai.streamToolLoop(
      {
        role: 'chat',
        organizationId,
        system: instructions(),
        instructions,
        messages: [...history.messages, { role: 'user', content: ask.text }],
        tools,
        maxSteps: KIT_MAX_STEPS,
        stopWhen: stopOnFailedRead(log),
        describe: () => describeCalls(log),
        timeoutMs: CHAT_TIMEOUT_MS,
        abortSignal,
        onStatus,
      },
      onDelta,
    );

    if (log.failure) {
      const failures = history.lookupFailures + 1;
      const reply = unavailableReply(language, { failures, dataset: log.failure.dataset });
      onDelta(reply);
      return { text: reply, reads: [], lookupFailed: true, support: failures >= SUPPORT_AFTER_FAILURES };
    }
    return { text, guide: log.guide, reads: log.reads, lookupFailed: false, support };
  }

  private emitReply(plan: ReplyAskPlan, emit: KitStreamEmit): TurnReply {
    emit({ event: 'delta', data: { text: plan.reply } });
    return fixedReply(plan);
  }

  private saveStartedChat(author: KitChatAuthor, ask: KitAsk, reply: SettledReply): Promise<KitConversationDetail> {
    const organizationId = this.tenantPrisma.organizationId;
    const [askedAt, answeredAt] = turnTimes(1);
    return runInTenantTransaction(this.prisma, organizationId, async (tx) => {
      const conversation = await this.createConversation(tx, organizationId, author.id, ask.text);
      await tx.kitMessage.createMany({
        data: [
          {
            organizationId,
            conversationId: conversation.id,
            role: KitChatRole.USER,
            content: ask.content,
            createdAt: askedAt,
          },
          {
            organizationId,
            conversationId: conversation.id,
            role: KitChatRole.ASSISTANT,
            content: reply.content,
            sources: toSourcesJson(reply.sources),
            entities: toEntitiesJson(reply.entities),
            lookupFailed: reply.lookupFailed,
            createdAt: answeredAt,
          },
        ],
      });
      const messages = await tx.kitMessage.findMany({
        where: { conversationId: conversation.id },
        orderBy: { createdAt: 'asc' },
        select: MESSAGE_SELECT,
      });
      return { ...conversation, messages: messages.map(toMessageResponse) };
    });
  }

  private saveSentMessage(conversationId: string, ask: KitAsk, reply: SettledReply): Promise<KitChatMessageResponse> {
    const organizationId = this.tenantPrisma.organizationId;
    const [askedAt, answeredAt] = turnTimes(1);
    return runInTenantTransaction(this.prisma, organizationId, async (tx) => {
      await tx.kitMessage.create({
        data: { organizationId, conversationId, role: KitChatRole.USER, content: ask.content, createdAt: askedAt },
      });
      const assistant = await tx.kitMessage.create({
        data: {
          organizationId,
          conversationId,
          role: KitChatRole.ASSISTANT,
          content: reply.content,
          sources: toSourcesJson(reply.sources),
          entities: toEntitiesJson(reply.entities),
          lookupFailed: reply.lookupFailed,
          createdAt: answeredAt,
        },
        select: MESSAGE_SELECT,
      });
      await this.touch(tx, conversationId);
      return toMessageResponse(assistant);
    });
  }

  private async startWithDocument(
    author: KitChatAuthor,
    ask: KitAsk,
    plan: DocumentAskPlan,
    history: KitHistory,
    replyPrefix: string,
  ): Promise<KitConversationDetail> {
    assertInstruction(plan.command);
    const organizationId = this.tenantPrisma.organizationId;
    const jobs = documentJobs(plan);
    const [askedAt, ...answeredAt] = turnTimes(jobs.length);

    const created = await runInTenantTransaction(this.prisma, organizationId, async (tx) => {
      const conversation = await this.createConversation(
        tx,
        organizationId,
        author.id,
        mentionsAsText(plan.command.instruction),
      );
      await tx.kitMessage.create({
        data: {
          organizationId,
          conversationId: conversation.id,
          role: KitChatRole.USER,
          content: ask.content,
          createdAt: askedAt,
        },
      });
      const assistants: KitChatMessageResponse[] = [];
      for (const [index, job] of jobs.entries()) {
        assistants.push(
          await this.createPendingTurn(tx, organizationId, conversation.id, job.command, answeredAt[index], replyPrefix),
        );
      }
      return { conversation, assistants };
    });

    this.startGenerations(organizationId, author, created.assistants, jobs, plan, history, replyPrefix);

    const messages = await this.tenantPrisma.client.kitMessage.findMany({
      where: { conversationId: created.conversation.id },
      orderBy: { createdAt: 'asc' },
      select: MESSAGE_SELECT,
    });
    return { ...created.conversation, messages: messages.map(toMessageResponse) };
  }

  /** Saves the user's turn and one pending assistant turn per file. */
  private async sendWithDocument(
    conversationId: string,
    author: KitChatAuthor,
    ask: KitAsk,
    plan: DocumentAskPlan,
    history: KitHistory,
  ): Promise<KitChatMessageResponse[]> {
    assertInstruction(plan.command);
    const organizationId = this.tenantPrisma.organizationId;
    const jobs = documentJobs(plan);
    const [askedAt, ...answeredAt] = turnTimes(jobs.length);

    const assistants = await runInTenantTransaction(this.prisma, organizationId, async (tx) => {
      await tx.kitMessage.create({
        data: { organizationId, conversationId, role: KitChatRole.USER, content: ask.content, createdAt: askedAt },
      });
      const created: KitChatMessageResponse[] = [];
      for (const [index, job] of jobs.entries()) {
        created.push(await this.createPendingTurn(tx, organizationId, conversationId, job.command, answeredAt[index]));
      }
      await this.touch(tx, conversationId);
      return created;
    });

    this.startGenerations(organizationId, author, assistants, jobs, plan, history);
    return assistants;
  }

  private async createPendingTurn(
    tx: Prisma.TransactionClient,
    organizationId: string,
    conversationId: string,
    command: DocumentCommand,
    createdAt: Date,
    replyPrefix = '',
  ): Promise<KitChatMessageResponse> {
    const message = await tx.kitMessage.create({
      data: {
        organizationId,
        conversationId,
        role: KitChatRole.ASSISTANT,
        content: `${replyPrefix}${PENDING_REPLY}`,
        createdAt,
      },
      select: { id: true, role: true, content: true, createdAt: true },
    });
    const document = await this.documents.createPendingDocument(tx, {
      organizationId,
      messageId: message.id,
      instruction: command.instruction,
    });
    return { ...message, sources: [], entities: [], document };
  }

  private startGenerations(
    organizationId: string,
    author: KitChatAuthor,
    assistants: KitChatMessageResponse[],
    jobs: DocumentJob[],
    plan: DocumentAskPlan,
    history: KitHistory,
    replyPrefix = '',
  ): void {
    // The scope is resolved (and cached) for this request before any reply; the
    // documents render after the response, so they carry the value with them.
    void this.propertyScope.resolve().then((propertyScope) =>
      Promise.all(
        jobs.map((job, index) => {
          const assistant = assistants[index];
          const documentId = assistant?.document?.id;
          if (!documentId) return Promise.resolve();
          return this.documents.generateDocument({
            documentId,
            organizationId,
            propertyScope,
            permissions: author.permissions,
            userId: author.id,
            messageId: assistant.id,
            instruction: job.command.instruction,
            explicitFormat: job.command.explicitFormat,
            history: history.messages,
            plan: plan.dataPlan,
            residents: job.residents,
            perResident: job.perResident,
            recentResidentIds: history.residentIds,
            preparedBy: author.name,
            // Only the first file of a split opens the conversation.
            replyPrefix: index === 0 ? replyPrefix : '',
          });
        }),
      ),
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

  private async historyFor(conversationId: string, userId: string): Promise<KitHistory> {
    const conversation = await this.tenantPrisma.client.kitConversation.findFirst({
      where: { id: conversationId, userId },
      select: {
        messages: {
          orderBy: { createdAt: 'desc' },
          take: HISTORY_LIMIT,
          select: { role: true, content: true },
        },
        _count: { select: { messages: { where: { lookupFailed: true } } } },
      },
    });
    if (!conversation) throw new NotFoundException('Conversation not found');

    const messages = conversation.messages.reverse();
    const mentioned = messages
      .filter((message) => message.role === KitChatRole.USER)
      .flatMap((message) => mentionedResidentIds(message.content));
    return {
      messages: messages.map((message) => ({
        role: toChatRole(message.role),
        content:
          message.role === KitChatRole.ASSISTANT
            ? withoutCitations(message.content)
            : mentionsAsText(message.content),
      })),
      residentIds: [...new Set(mentioned)],
      lookupFailures: conversation._count.messages,
    };
  }

  private touch(tx: Prisma.TransactionClient, conversationId: string) {
    return tx.kitConversation.update({
      where: { id: conversationId },
      data: { updatedAt: new Date() },
    });
  }
}

/**
 * One job per file. A letter to several picked tenants splits into one per
 * tenant, each instruction keeping only its own tenant's mention.
 */
function documentJobs(plan: DocumentAskPlan): DocumentJob[] {
  if (!plan.perResident) {
    return [{ command: plan.command, residents: plan.residents, perResident: false }];
  }
  return plan.residents.map((resident) => ({
    command: { ...plan.command, instruction: keepOnlyMention(plan.command.instruction, resident.id) },
    residents: [resident],
    perResident: true,
  }));
}

/**
 * The asking turn, then `replies` answers, a millisecond apart. Messages saved
 * in one transaction would otherwise share a timestamp and reload in any order.
 */
function turnTimes(replies: number): Date[] {
  const now = Date.now();
  return Array.from({ length: replies + 1 }, (_, index) => new Date(now + index));
}

/**
 * The system prompt for each step of a chat turn. Guide sections and SOURCES
 * grow as the tools read them, so it is rebuilt from the log every step.
 */
function chatInstructions(
  ask: KitAsk,
  language: ReplyLanguage,
  log: KitToolLog,
  pages: readonly KitAppPage[],
  support: boolean,
): string {
  return [
    CHAT_SYSTEM_PROMPT,
    lookupContext(manilaDateOnly(new Date())),
    replyLanguageContext(language),
    ask.residents.length > 0 ? residentsContext(ask.residents) : null,
    log.guide ? guideContext(log.guide) : null,
    sourcesContext(citableSources(log.guide, pages, { support })),
  ]
    .filter((part) => part !== null)
    .join('\n\n');
}

/** A fixed reply: it reads nothing and cites only the fixed sources. */
function fixedReply(plan: ReplyAskPlan): TurnReply {
  return { text: plan.reply, reads: [], lookupFailed: plan.lookupFailed, support: plan.support };
}

/**
 * A reply as saved: its markers settled against the sources this turn could
 * cite, and the records its reads returned that the reply used and the asker
 * can open.
 */
function settle(reply: TurnReply, author: KitChatAuthor): SettledReply {
  const cited = citeReply(reply.text, citableSources(reply.guide, pagesOf(author), { support: reply.support }));
  return {
    ...cited,
    entities: turnEntities(reply.reads, author.permissions, withoutCitations(cited.content)),
    lookupFailed: reply.lookupFailed,
  };
}

/**
 * The app pages Kit may link for this asker: none when their permissions are
 * unknown, not even the Dashboard every member can open.
 */
function pagesOf(author: KitChatAuthor): KitAppPage[] {
  return author.permissions ? appPagesFor(author.permissions) : [];
}

function toSourcesJson(sources: readonly KitSource[]): Prisma.InputJsonValue {
  return sources.map((source) => ({ ...source }));
}

/** Optional fields left unset are left out, since JSON has no undefined. */
function toEntitiesJson(entities: readonly KitEntity[]): Prisma.InputJsonValue {
  return entities.map((entity) =>
    Object.fromEntries(Object.entries(entity).filter(([, value]) => value !== undefined)),
  );
}

/** A saved message for the client, its sources and entities checked on the way out. */
function toMessageResponse<T extends StoredMessage>(
  message: T,
): T & { sources: KitSource[]; entities: KitEntity[] } {
  return { ...message, sources: readSources(message.sources), entities: readEntities(message.entities) };
}

function assertInstruction(command: DocumentCommand): void {
  if (!command.instruction) throw new BadRequestException(EMPTY_COMMAND_HINT);
}

function toTitle(content: string): string {
  const flat = content.trim().replace(/\s+/g, ' ');
  return flat.length <= TITLE_MAX ? flat : `${flat.slice(0, TITLE_MAX - 1).trimEnd()}…`;
}
