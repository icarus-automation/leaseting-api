import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { KitChatRole, Prisma } from '@prisma/client';

import { AiService } from '../../core/ai/ai.service';
import { ChatMessage } from '../../core/ai/ai.types';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { buildDigest } from './data/dataset-digest.util';
import { KitDataService } from './data/kit-data.service';
import { CHAT_ROW_LIMIT } from './data/row-limits.const';
import { CHAT_SYSTEM_PROMPT, OFF_TOPIC_REPLY, noMatchReply, recordsContext } from './kit-chat.prompt';
import { DocumentCommand, parseDocumentCommand } from './documents/document-command.util';
import {
  DOCUMENT_SELECT,
  KitDocumentResponse,
  KitDocumentService,
  PENDING_REPLY,
  toChatRole,
} from './documents/kit-document.service';

/** Enough context to stay coherent without letting the prompt grow forever. */
const HISTORY_LIMIT = 20;

/**
 * Answering from records means naming them; a terse cap truncates mid-list.
 * The plain figure is for turns with no data behind them, where a long answer
 * is padding rather than substance.
 */
const CHAT_MAX_TOKENS = 600;
const CHAT_MAX_TOKENS_WITH_DATA = 1_400;
const CHAT_TIMEOUT_MS = 60_000;
/** Titles are the first words of the opening question, trimmed to fit a list row. */
const TITLE_MAX = 60;

/**
 * Joins the original request to the refinement.
 *
 * An em-dash rather than "and": the second half qualifies the first rather
 * than adding a second document to it, and the router reads "X — also show the
 * property" as one request where "X and also show the property" is ambiguous.
 */
const REFINEMENT_JOIN = '—';

const EMPTY_COMMAND_HINT =
  'Tell me what to build after /document — for example: /document a late-rent notice for unit 4B.';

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
  /** Present only on turns that produced a file. */
  document?: KitDocumentResponse | null;
}

export interface KitConversationDetail extends KitConversationSummary {
  messages: KitChatMessageResponse[];
}

/** Identifies the asker: `id` scopes the transcript, `name` signs the document. */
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

/**
 * Saved conversations with Kit.
 *
 * Private per user on top of the RLS org scope — every read and write filters
 * on userId as well, so a colleague in the same organization cannot open
 * someone else's transcript by guessing an id.
 *
 * For ordinary chat the model is called before anything is written, so a failed
 * reply leaves no half-conversation behind. A `/document` turn deliberately
 * inverts that: the file takes long enough that the user needs to see their
 * request land immediately, so the turn is written first and generation runs
 * behind it, reporting back into the row it already owns.
 */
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

  /** Opens a conversation with its first question and Kit's answer. */
  async startConversation(author: KitChatAuthor, content: string): Promise<KitConversationDetail> {
    const command = parseDocumentCommand(content);
    if (command) return this.startWithDocument(author, content, command);

    const organizationId = this.tenantPrisma.organizationId;
    const reply = await this.answer(organizationId, content, []);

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

  /** Adds a turn to an existing conversation and returns Kit's reply. */
  async sendMessage(
    conversationId: string,
    author: KitChatAuthor,
    content: string,
  ): Promise<KitChatMessageResponse> {
    const history = await this.historyFor(conversationId, author.id);

    const command = parseDocumentCommand(content);
    if (command) return this.sendWithDocument(conversationId, author, content, command, history);

    const organizationId = this.tenantPrisma.organizationId;
    const reply = await this.answer(organizationId, content, history);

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

  /**
   * "That, but also X" — a second document built on the first request.
   *
   * The two instructions are joined and sent through the ordinary /document
   * path rather than replayed from a cached plan. That costs one routing call
   * (a few hundred tokens, under a second) and buys the thing a replay cannot:
   * "as a spreadsheet" or "only Mabini Court" actually changes the format and
   * the filters, instead of decorating a query that was fixed before the user
   * asked.
   *
   * The combined text is written into the transcript as the user's own turn,
   * so the conversation stays a faithful log — someone reading it later sees
   * the request that produced the file, not a fragment that could not have.
   */
  async refineDocument(
    documentId: string,
    author: KitChatAuthor,
    refinement: string,
  ): Promise<KitChatMessageResponse> {
    const organizationId = this.tenantPrisma.organizationId;
    const source = await this.documents.getDocumentSource(documentId, organizationId, author.id);

    const content = `/document ${source.instruction} ${REFINEMENT_JOIN} ${refinement.trim()}`;
    const command = parseDocumentCommand(content);
    // Unreachable: the string above always starts with the trigger. Kept as a
    // value rather than an assertion so a future edit to the prefix fails here
    // instead of silently posting an ordinary chat turn.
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

  /**
   * One ordinary chat reply, with the user's own records in front of it when
   * the question needs them.
   *
   * The router runs on every turn, including the ones that plainly need no
   * data — a short routing call is cheap next to the cost of guessing wrong
   * and telling someone to go look at the Bills screen for an answer we could
   * have read ourselves. It also decides whether the question is Kit's to
   * answer at all, which is why an off-topic turn costs one call rather than
   * two and never reaches the model that would have obliged.
   *
   * A failed lookup degrades to answering without data rather than failing the
   * turn. That is the right trade *here* and not in /document: a chat reply
   * with no figures reads as a chat reply with no figures, where a document
   * with no figures reads as a finished deliverable.
   */
  private async answer(
    organizationId: string,
    content: string,
    history: ChatMessage[],
  ): Promise<string> {
    const outcome = await this.data.read({
      organizationId,
      instruction: content,
      history,
      limit: CHAT_ROW_LIMIT,
    });

    if (outcome.kind === 'off_topic') return OFF_TOPIC_REPLY;
    // Canned rather than generated: the answer is already known, and handing a
    // model an empty result set alongside a name is exactly the setup where it
    // fills the gap with a plausible-sounding balance.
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

  /** A brand-new conversation whose opening turn is a document request. */
  private async startWithDocument(
    author: KitChatAuthor,
    content: string,
    command: DocumentCommand,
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

    this.startGeneration(organizationId, author, created.assistant, command, []);

    const messages = await this.tenantPrisma.client.kitMessage.findMany({
      where: { conversationId: created.conversation.id },
      orderBy: { createdAt: 'asc' },
      select: MESSAGE_SELECT,
    });
    return { ...created.conversation, messages };
  }

  /** A document request inside a conversation that already has context. */
  private async sendWithDocument(
    conversationId: string,
    author: KitChatAuthor,
    content: string,
    command: DocumentCommand,
    history: ChatMessage[],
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

    this.startGeneration(organizationId, author, assistant, command, history);
    return assistant;
  }

  /** The placeholder assistant turn plus the PENDING document hanging off it. */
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

  /**
   * Fires generation after the transaction has committed — the background run
   * updates rows this transaction is still creating, so starting it any earlier
   * races the commit. Detached on purpose: the caller's response must not wait
   * on the model, and every failure is recorded on the document row rather than
   * raised here.
   */
  private startGeneration(
    organizationId: string,
    author: KitChatAuthor,
    assistant: KitChatMessageResponse,
    command: DocumentCommand,
    history: ChatMessage[],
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

  /**
   * The recent turns, oldest first, for a conversation this user owns.
   *
   * Throws rather than returning empty when the conversation is not theirs:
   * an unowned id must not quietly become a new conversation's worth of
   * context, and every caller here is about to write into it.
   */
  private async historyFor(conversationId: string, userId: string): Promise<ChatMessage[]> {
    const conversation = await this.tenantPrisma.client.kitConversation.findFirst({
      where: { id: conversationId, userId },
      select: {
        messages: {
          // Newest-first so the LIMIT keeps the *recent* turns; reversed below
          // because the model needs them the other way round.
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

  /** Touches the parent so the history list re-sorts to the top. */
  private touch(tx: Prisma.TransactionClient, conversationId: string) {
    return tx.kitConversation.update({
      where: { id: conversationId },
      data: { updatedAt: new Date() },
    });
  }
}

/** `/document` on its own is a question, not a request — answer it as one. */
function assertInstruction(command: DocumentCommand): void {
  if (!command.instruction) throw new BadRequestException(EMPTY_COMMAND_HINT);
}

function toTitle(content: string): string {
  const flat = content.trim().replace(/\s+/g, ' ');
  return flat.length <= TITLE_MAX ? flat : `${flat.slice(0, TITLE_MAX - 1).trimEnd()}…`;
}
