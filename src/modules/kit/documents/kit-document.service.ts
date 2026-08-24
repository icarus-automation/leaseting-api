import {
  BadRequestException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { KitChatRole, KitDocumentFormat, KitDocumentStatus, Prisma } from '@prisma/client';

import { AiService } from '../../../core/ai/ai.service';
import { ChatMessage } from '../../../core/ai/ai.types';
import { PrismaService } from '../../../core/database/prisma.service';
import { runInTenantTransaction, withTenantContext } from '../../../core/database/tenant-context';
import { KitDataService } from '../data/kit-data.service';
import { XLSX_ROW_LIMIT } from '../data/row-limits.const';
import type { DatasetResult } from '../data/dataset.types';
import { toFileStem } from './document-command.util';
import {
  DOCUMENT_SYSTEM_PROMPT,
  datasetDirective,
  emptyDatasetDirective,
  formatDirective,
} from './document-prompt.const';
import { documentSpecSchema, normalizeSpec } from './document-spec';
import { DOCUMENT_TTL_MS, KitDocumentStore, MAX_DOCUMENT_BYTES } from './kit-document-store.service';
import { renderPdf } from './pdf-renderer.util';
import { capRows, resolveDocument, resolveFormat, rowLimitFor } from './resolve-document';
import { renderXlsx } from './xlsx-renderer.util';

/**
 * Past this, a PENDING row is treated as dead. Generation is one model call
 * plus a render, so anything still running is a process that restarted
 * mid-flight — without this the card would spin forever.
 */
const GENERATION_TIMEOUT_MS = 3 * 60 * 1000;

/**
 * Empty on purpose: while the file is building, the card underneath already
 * says so, and a bubble repeating it just adds noise. Kit's own line replaces
 * this the moment the document lands.
 */
export const PENDING_REPLY = '';
const FAILED_REPLY = 'I could not finish that document.';

/** A document is one long call where quality is the point; budget accordingly. */
const DOCUMENT_MAX_TOKENS = 8_000;
const DOCUMENT_TIMEOUT_MS = 120_000;

/**
 * Refused before a completion is spent. `/document` is the more expensive
 * place to be off topic than chat is — the output is a file with a title and
 * a download button, which reads as something the app endorses.
 */
const OFF_TOPIC_DOCUMENT =
  'I only build documents about property management — notices, statements, rent rolls, ' +
  'checklists and the like, from your own records. That one is outside what I cover.';

/**
 * The message that replaces a blank template.
 *
 * Handing back an empty fill-it-in-yourself spreadsheet when the lookup failed
 * is the worst available outcome: it looks like a finished deliverable, it is
 * indistinguishable from the case where the query genuinely returned nothing,
 * and the user only finds out by reading every empty row. Failing loudly costs
 * them one retry and tells the truth.
 */
const RECORDS_UNAVAILABLE =
  'I could not reach your records just now, so I stopped rather than hand you a blank ' +
  'form that looks like a finished list. Try again in a moment.';

/**
 * A named party that does not exist.
 *
 * Refused rather than built. A notice addressed to a misspelled tenant is the
 * worst kind of output this feature can produce: it renders perfectly, carries
 * the letterhead, and every figure on it is blank — which is only obvious to
 * someone who reads it before sending.
 */
function noMatch(search: string): string {
  return (
    `I could not find "${search}" in your records, so I did not build this — a notice ` +
    'addressed to the wrong name is worse than none. Check the spelling on the Tenants ' +
    'screen and ask again.'
  );
}

const FILE_EXTENSION: Record<KitDocumentFormat, string> = {
  [KitDocumentFormat.PDF]: 'pdf',
  [KitDocumentFormat.XLSX]: 'xlsx',
};

const CONTENT_TYPE: Record<KitDocumentFormat, string> = {
  [KitDocumentFormat.PDF]: 'application/pdf',
  [KitDocumentFormat.XLSX]: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

export interface KitDocumentResponse {
  id: string;
  status: KitDocumentStatus;
  format: KitDocumentFormat | null;
  title: string;
  fileName: string | null;
  error: string | null;
  expiresAt: Date;
}

/**
 * What a poll returns: the document *and* the turn it hangs under.
 *
 * Both move at once — the assistant's placeholder text is replaced by Kit's
 * own line the moment the file lands — so returning only the document would
 * leave the bubble above it still saying "working on it" forever.
 */
export interface KitDocumentTurn {
  messageId: string;
  content: string;
  document: KitDocumentResponse;
}

export interface GenerateDocumentInput {
  documentId: string;
  organizationId: string;
  userId: string;
  messageId: string;
  instruction: string;
  /** Set when the request named a format; overrides whatever the model picks. */
  explicitFormat: KitDocumentFormat | null;
  /** Earlier turns, oldest first — "make that a PDF" has to resolve to something. */
  history: ChatMessage[];
  preparedBy: string;
}

export const DOCUMENT_SELECT = {
  id: true,
  status: true,
  format: true,
  title: true,
  fileName: true,
  error: true,
  expiresAt: true,
} as const;

/**
 * Builds the files behind `/document`.
 *
 * A singleton, not request-scoped, and every method takes its organization and
 * user explicitly: generation outruns the HTTP request that started it, so by
 * the time the model answers there is no session left to read them from.
 */
@Injectable()
export class KitDocumentService {
  private readonly logger = new Logger(KitDocumentService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ai: AiService,
    private readonly store: KitDocumentStore,
    private readonly data: KitDataService,
  ) {}

  /**
   * The PENDING row, created in the same transaction as the message it hangs
   * off. `tx` is required rather than optional so a document can never exist
   * without the turn that explains it.
   */
  createPending(
    tx: Prisma.TransactionClient,
    input: { organizationId: string; messageId: string; instruction: string },
  ): Promise<KitDocumentResponse> {
    return tx.kitDocument.create({
      data: {
        organizationId: input.organizationId,
        messageId: input.messageId,
        title: provisionalTitle(input.instruction),
        instruction: input.instruction,
        expiresAt: new Date(Date.now() + DOCUMENT_TTL_MS),
      },
      select: DOCUMENT_SELECT,
    });
  }

  /**
   * The request behind a document, and the conversation it belongs to.
   *
   * Read for "Refine", which is only ever "that, but also X" — X on its own
   * routes to nothing, and asking the user to retype the original is the
   * revision cost this feature exists to remove. Ownership is checked the same
   * way a download is: organization by RLS, then the transcript's own user.
   */
  async findSource(
    id: string,
    organizationId: string,
    userId: string,
  ): Promise<{ instruction: string; conversationId: string }> {
    const document = await withTenantContext(this.prisma, organizationId).kitDocument.findFirst({
      where: { id, organizationId, message: { conversation: { userId } } },
      select: { instruction: true, title: true, message: { select: { conversationId: true } } },
    });
    if (!document) throw new NotFoundException('Document not found');
    return {
      // Rows written before the column existed carry "", and their title is
      // the same request truncated — a worse starting point than the original,
      // but far better than refining against nothing.
      instruction: document.instruction || document.title,
      conversationId: document.message.conversationId,
    };
  }

  /**
   * Runs the generation to completion. Never throws — it owns the failure by
   * writing it to the row, because there is no caller left to catch it.
   */
  async generate(input: GenerateDocumentInput): Promise<void> {
    try {
      await this.runGeneration(input);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Document ${input.documentId} failed: ${message}`);
      await this.markFailed(input, userFacingError(error));
    }
  }

  private async runGeneration(input: GenerateDocumentInput): Promise<void> {
    // Read first: what came back decides whether this document gets built at
    // all, the prompt the model sees, and — when the user did not name one —
    // the format the file ends up in.
    const outcome = await this.data.read({
      organizationId: input.organizationId,
      instruction: input.instruction,
      history: input.history,
      // The larger of the two caps — the format is not settled yet, and
      // trimming later is free where a second query would not be.
      limit: XLSX_ROW_LIMIT,
    });

    // All three stop before the expensive call rather than after it.
    if (outcome.kind === 'off_topic') throw new BadRequestException(OFF_TOPIC_DOCUMENT);
    if (outcome.kind === 'unavailable') throw new ServiceUnavailableException(RECORDS_UNAVAILABLE);
    if (outcome.kind === 'no_match') throw new BadRequestException(noMatch(outcome.search));

    const retrieved = outcome.kind === 'records' ? outcome.result : null;

    // Settled before the document is written, not after. The model is then
    // told which medium it is writing for, so the content suits the container
    // it lands in — and the same request stops coming back as a spreadsheet
    // one time and a PDF the next.
    const format = resolveFormat(input.explicitFormat, outcome.shape, retrieved?.rows.length ?? 0);
    // Capped first too, so the row count the prompt quotes is the count that
    // actually reaches the file.
    const capped = retrieved ? capRows(retrieved, rowLimitFor(format)) : null;

    const spec = normalizeSpec(
      await this.ai.object({
        role: 'document',
        organizationId: input.organizationId,
        system: buildPrompt(format, capped),
        messages: [...input.history, { role: 'user', content: input.instruction }],
        schema: documentSpecSchema,
        maxOutputTokens: DOCUMENT_MAX_TOKENS,
        timeoutMs: DOCUMENT_TIMEOUT_MS,
        describe: (value) => `${format} "${value.title}" (${value.blocks.length} blocks)`,
      }),
    );

    const resolved = resolveDocument(spec, capped, format);

    const organizationName = await this.organizationName(input.organizationId);
    const generatedAt = new Date();
    const renderInput = {
      spec: resolved.spec,
      data: resolved.data,
      organizationName,
      preparedBy: input.preparedBy,
      generatedAt,
    };

    const bytes =
      format === KitDocumentFormat.PDF ? await renderPdf(renderInput) : await renderXlsx(renderInput);

    if (bytes.byteLength > MAX_DOCUMENT_BYTES) {
      throw new Error(`Rendered document is ${bytes.byteLength} bytes, over the cap`);
    }

    const fileName = `${toFileStem(spec.fileName || spec.title)}.${FILE_EXTENSION[format]}`;
    const expiresAt = this.store.put(input.documentId, {
      bytes,
      fileName,
      contentType: CONTENT_TYPE[format],
      userId: input.userId,
    });

    await runInTenantTransaction(this.prisma, input.organizationId, async (tx) => {
      await tx.kitDocument.update({
        where: { id: input.documentId },
        data: {
          status: KitDocumentStatus.READY,
          format,
          title: spec.title,
          fileName,
          expiresAt,
          error: null,
        },
      });
      await tx.kitMessage.update({
        where: { id: input.messageId },
        data: { content: spec.reply },
      });
    });
  }

  /** The turn as the transcript should show it right now. */
  async getDocumentTurn(
    id: string,
    organizationId: string,
    userId: string,
  ): Promise<KitDocumentTurn> {
    const document = await this.findOwned(id, organizationId, userId);
    if (!document) throw new NotFoundException('Document not found');
    const settled = await this.settleIfStalled(document, organizationId);
    return {
      messageId: document.messageId,
      // A settled row rewrote the turn too, so read the reply from there
      // rather than the placeholder this query loaded a moment earlier.
      content: settled.status === document.status ? document.message.content : FAILED_REPLY,
      document: settled,
    };
  }

  /** The bytes, or a 404 once they have lapsed. */
  async openDownload(
    id: string,
    organizationId: string,
    userId: string,
  ): Promise<{ bytes: Buffer; fileName: string; contentType: string }> {
    const document = await this.findOwned(id, organizationId, userId);
    if (!document) throw new NotFoundException('Document not found');

    const stored = this.store.take(id, userId);
    if (!stored) {
      throw new NotFoundException('That file has expired. Ask Kit to build it again.');
    }
    return { bytes: stored.bytes, fileName: stored.fileName, contentType: stored.contentType };
  }

  /**
   * Ownership runs message → conversation → user, so a document is reachable
   * only by the person whose transcript it sits in — matching how the rest of
   * Kit's chat treats a conversation as private within the organization.
   */
  private async findOwned(id: string, organizationId: string, userId: string) {
    // kit_documents is FORCE-RLS: read it through the tenant client or the
    // policy matches zero rows and every download 404s in production, where
    // the app connects as a non-superuser role.
    return withTenantContext(this.prisma, organizationId).kitDocument.findFirst({
      where: { id, organizationId, message: { conversation: { userId } } },
      select: {
        ...DOCUMENT_SELECT,
        createdAt: true,
        messageId: true,
        message: { select: { content: true } },
      },
    });
  }

  /**
   * A row still PENDING past the timeout belongs to a run that will never
   * report back. Settling it on read keeps the card honest without a job
   * table, and self-heals whatever a restart left behind.
   */
  private async settleIfStalled(
    document: KitDocumentResponse & { createdAt: Date; messageId: string },
    organizationId: string,
  ): Promise<KitDocumentResponse> {
    const stalled =
      document.status === KitDocumentStatus.PENDING &&
      Date.now() - document.createdAt.getTime() > GENERATION_TIMEOUT_MS;
    if (!stalled) return toResponse(document);

    const error = 'Kit stopped partway through this one. Ask again and it will start over.';
    await runInTenantTransaction(this.prisma, organizationId, async (tx) => {
      await tx.kitDocument.update({
        where: { id: document.id },
        data: { status: KitDocumentStatus.FAILED, error },
      });
      // The turn is left holding an empty placeholder otherwise — the same
      // rewrite markFailed() does, for the run that never got to report back.
      await tx.kitMessage.update({
        where: { id: document.messageId },
        data: { content: FAILED_REPLY },
      });
    });
    return { ...toResponse(document), status: KitDocumentStatus.FAILED, error };
  }

  private async markFailed(input: GenerateDocumentInput, error: string): Promise<void> {
    try {
      await runInTenantTransaction(this.prisma, input.organizationId, async (tx) => {
        await tx.kitDocument.update({
          where: { id: input.documentId },
          data: { status: KitDocumentStatus.FAILED, error },
        });
        await tx.kitMessage.update({
          where: { id: input.messageId },
          data: { content: FAILED_REPLY },
        });
      });
    } catch (writeError) {
      // Nothing left to try. The stalled-row sweep in settleIfStalled() is the
      // backstop, so the card resolves either way.
      this.logger.error(
        `Could not record the failure of document ${input.documentId}`,
        writeError instanceof Error ? writeError.stack : String(writeError),
      );
    }
  }

  private async organizationName(organizationId: string): Promise<string> {
    const organization = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: { name: true },
    });
    return organization?.name ?? 'Property Management';
  }
}

/**
 * The system prompt for one request.
 *
 * Three states, and they are genuinely different documents: rows to place, a
 * lookup that found nothing, and a request that never needed records at all.
 * Collapsing the middle one into the last would have Kit hand back a blank
 * form without ever mentioning that it looked.
 *
 * The fourth state — a lookup that could not be completed — never gets here.
 * It is refused upstream, because it is the one case where a blank form would
 * be a lie rather than a finding.
 *
 * The format is always stated, whether or not the user named one: it is
 * already decided by the time this runs, and a model writing for a container
 * it has not been told about is how a spreadsheet ends up holding a letter.
 */
function buildPrompt(format: KitDocumentFormat, retrieved: DatasetResult | null): string {
  const base = DOCUMENT_SYSTEM_PROMPT + formatDirective(format);
  if (!retrieved) return base;
  return (
    base +
    (retrieved.rows.length > 0
      ? datasetDirective(retrieved)
      : emptyDatasetDirective(retrieved))
  );
}

/** Drops the columns the query needed but the client has no business seeing. */
function toResponse(document: KitDocumentResponse): KitDocumentResponse {
  const { id, status, format, title, fileName, error, expiresAt } = document;
  return { id, status, format, title, fileName, error, expiresAt };
}

/** Something to call the document before the model has titled it. */
function provisionalTitle(instruction: string): string {
  const flat = instruction.trim().replace(/\s+/g, ' ');
  if (!flat) return 'Document';
  return flat.length <= 60 ? flat : `${flat.slice(0, 59).trimEnd()}…`;
}

/**
 * Kit's own messages are already written for the user; anything else is an
 * internal fault they can do nothing with, so it gets a plain sentence instead.
 */
function userFacingError(error: unknown): string {
  if (error instanceof HttpException) {
    const response = error.getResponse();
    if (typeof response === 'string') return response;
    if (response && typeof response === 'object' && 'message' in response) {
      const { message } = response;
      if (typeof message === 'string') return message;
    }
  }
  return 'Something went wrong while building this. Try asking again.';
}

/** True when a turn is Kit's rather than the user's — history maps roles 1:1. */
export function toChatRole(role: KitChatRole): ChatMessage['role'] {
  return role === KitChatRole.USER ? 'user' : 'assistant';
}
