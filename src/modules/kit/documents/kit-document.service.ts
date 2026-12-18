import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { KitChatRole, KitDocumentFormat, KitDocumentStatus, Prisma } from '@prisma/client';

import { AiService } from '../../../core/ai/ai.service';
import { ChatMessage } from '../../../core/ai/ai.types';
import type { Permission } from '../../../core/auth/permissions';
import type { PropertyScope } from '../../../core/auth/property-scope';
import { PrismaService } from '../../../core/database/prisma.service';
import { runInTenantTransaction, withTenantContext } from '../../../core/database/tenant-context';
import type { DataPlan, DocumentShape } from '../data/data-plan';
import { KitDataService, accessDeniedReply } from '../data/kit-data.service';
import type { UnresolvedProperty } from '../data/kit-lookup';
import { XLSX_ROW_LIMIT } from '../data/row-limits.const';
import type { DatasetResult } from '../data/dataset.types';
import { toFileStem } from './document-command.util';
import { DOCUMENT_FORMATS, rowLimitFor } from './document-format.const';
import {
  DOCUMENT_SYSTEM_PROMPT,
  datasetDirective,
  emptyDatasetDirective,
  formatDirective,
  residentsDirective,
} from './document-prompt.const';
import { DocumentSpec, documentSpecSchema, normalizeSpec } from './document-spec';
import {
  DOCUMENT_TTL_MS,
  KitDocumentStoreService,
  MAX_DOCUMENT_BYTES,
} from './kit-document-store.service';
import { renderPdf } from './pdf-renderer.util';
import { type RenderTable } from './render-table';
import { capRows, resolveDocument, resolveFormat } from './resolve-document';
import { renderXlsx } from './xlsx-renderer.util';
import { residentLabel } from '../residents/resident-label.util';
import type { KitResident } from '../residents/resident-lookup';
import { mentionsAsText } from '../residents/resident-mention.util';

const GENERATION_TIMEOUT_MS = 3 * 60 * 1000;

export const PENDING_REPLY = '';
const FAILED_REPLY = 'I could not finish that document.';

const DOCUMENT_TIMEOUT_MS = 120_000;

const PROVISIONAL_TITLE_MAX = 60;

const AMBIGUOUS_NAMED_LIMIT = 5;

const OFF_TOPIC_DOCUMENT =
  'I only build documents about property management: notices, statements, rent rolls, ' +
  'checklists and the like, from your own records. That one is outside what I cover.';

const RECORDS_UNAVAILABLE =
  'I could not reach your records just now, so I stopped rather than hand you a blank ' +
  'form that looks like a finished list. Try again in a moment.';

function ambiguous(search: string, candidates: readonly KitResident[]): string {
  const named = candidates.slice(0, AMBIGUOUS_NAMED_LIMIT).map(residentLabel).join('; ');
  return (
    `More than one tenant matches "${search}" (${named}), so I did not build this. Type @ ` +
    'and pick the one you mean, then ask again.'
  );
}

function unresolvedProperty(match: UnresolvedProperty): string {
  if (match.kind === 'ambiguous') {
    const named = match.candidates.slice(0, AMBIGUOUS_NAMED_LIMIT).map((property) => property.name).join('; ');
    return `More than one property matches "${match.search}" (${named}), so I did not build this. Say which one and ask again.`;
  }
  const known = match.known.length > 0 ? ` Your properties include ${match.known.join(', ')}.` : '';
  return `I could not find a property matching "${match.search}", so I did not build this.${known}`;
}

function noMatch(search: string): string {
  return (
    `I could not find "${search}" in your records, so I did not build this. A notice ` +
    'addressed to the wrong name is worse than none. Check the spelling on the Tenants ' +
    'screen and ask again.'
  );
}

export interface KitDocumentResponse {
  id: string;
  status: KitDocumentStatus;
  format: KitDocumentFormat | null;
  title: string;
  fileName: string | null;
  error: string | null;
  expiresAt: Date;
}

export interface KitDocumentTurn {
  messageId: string;
  content: string;
  document: KitDocumentResponse;
}

export interface GenerateDocumentInput {
  documentId: string;
  organizationId: string;
  /** The asker's property limits, resolved before generation leaves the request. */
  propertyScope: PropertyScope;
  permissions?: readonly Permission[];
  userId: string;
  messageId: string;
  /** As stored: picked tenants appear as mention tokens. */
  instruction: string;
  /** Who the document is about, settled by id before generation started. */
  residents?: readonly KitResident[];
  /** One file of a letter split per tenant: it is written to `residents[0]` alone. */
  perResident?: boolean;
  /** Tenants mentioned earlier in the conversation. */
  recentResidentIds?: readonly string[];
  explicitFormat: KitDocumentFormat | null;
  history: ChatMessage[];
  plan?: DataPlan;
  preparedBy: string;
  replyPrefix?: string;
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

interface RetrievedRecords {
  result: DatasetResult | null;
  shape: DocumentShape | null;
  residents: readonly KitResident[];
}

interface ComposedDocument {
  spec: DocumentSpec;
  data: RenderTable | null;
  format: KitDocumentFormat;
}

@Injectable()
export class KitDocumentService {
  private readonly logger = new Logger(KitDocumentService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ai: AiService,
    private readonly store: KitDocumentStoreService,
    private readonly data: KitDataService,
  ) {}

  createPendingDocument(
    tx: Prisma.TransactionClient,
    input: { organizationId: string; messageId: string; instruction: string },
  ): Promise<KitDocumentResponse> {
    return tx.kitDocument.create({
      data: {
        organizationId: input.organizationId,
        messageId: input.messageId,
        title: provisionalTitle(mentionsAsText(input.instruction)),
        instruction: input.instruction,
        expiresAt: new Date(Date.now() + DOCUMENT_TTL_MS),
      },
      select: DOCUMENT_SELECT,
    });
  }

  async getDocumentSource(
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
      instruction: document.instruction || document.title,
      conversationId: document.message.conversationId,
    };
  }

  async generateDocument(input: GenerateDocumentInput): Promise<void> {
    try {
      await this.runGeneration(input);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Document ${input.documentId} failed: ${message}`);
      await this.markFailed(input, userFacingError(error));
    }
  }

  private async runGeneration(input: GenerateDocumentInput): Promise<void> {
    const composed = await this.composeDocument(input);
    const { bytes, fileName } = await this.renderDocument(composed, input);

    const expiresAt = this.store.storeDocument(input.documentId, {
      bytes,
      fileName,
      contentType: DOCUMENT_FORMATS[composed.format].contentType,
      userId: input.userId,
    });

    await this.publish(input, composed, fileName, expiresAt);
  }

  private async composeDocument(input: GenerateDocumentInput): Promise<ComposedDocument> {
    const retrieved = await this.readRecords(input);

    const format = resolveFormat(input.explicitFormat, retrieved.shape, retrieved.result?.rows.length ?? 0);
    const capped = retrieved.result ? capRows(retrieved.result, rowLimitFor(format)) : null;

    const spec = normalizeSpec(
      await this.ai.object({
        role: 'document',
        organizationId: input.organizationId,
        system: buildPrompt(format, capped, retrieved.residents, input.perResident ?? false),
        messages: [...input.history, { role: 'user', content: mentionsAsText(input.instruction) }],
        schema: documentSpecSchema,
        timeoutMs: DOCUMENT_TIMEOUT_MS,
        describe: (value) => `${format} "${value.title}" (${value.blocks.length} blocks)`,
      }),
    );

    const resolved = resolveDocument(spec, capped, format);
    return { spec: resolved.spec, data: resolved.data, format };
  }

  private async readRecords(input: GenerateDocumentInput): Promise<RetrievedRecords> {
    const outcome = await this.data.read({
      organizationId: input.organizationId,
      instruction: mentionsAsText(input.instruction),
      history: input.history,
      limit: XLSX_ROW_LIMIT,
      plan: input.plan,
      propertyScope: input.propertyScope,
      permissions: input.permissions,
      residents: input.residents,
      recentResidentIds: input.recentResidentIds,
    });

    if (outcome.kind === 'off_topic') throw new BadRequestException(OFF_TOPIC_DOCUMENT);
    if (outcome.kind === 'forbidden') throw new ForbiddenException(accessDeniedReply(outcome.dataset));
    // A file cannot be planned without the router, so it fails the way a failed read does.
    if (outcome.kind === 'unavailable' || outcome.kind === 'unplanned') {
      throw new ServiceUnavailableException(RECORDS_UNAVAILABLE);
    }
    if (outcome.kind === 'no_match') throw new BadRequestException(noMatch(outcome.search));
    if (outcome.kind === 'property') throw new BadRequestException(unresolvedProperty(outcome.match));
    if (outcome.kind === 'ambiguous') {
      throw new BadRequestException(ambiguous(outcome.search, outcome.candidates));
    }

    const residents =
      outcome.kind === 'records' && outcome.residents.length > 0 ? outcome.residents : (input.residents ?? []);
    return { result: outcome.kind === 'records' ? outcome.result : null, shape: outcome.shape, residents };
  }

  private async renderDocument(
    composed: ComposedDocument,
    input: GenerateDocumentInput,
  ): Promise<{ bytes: Buffer; fileName: string }> {
    const renderInput = {
      spec: composed.spec,
      data: composed.data,
      organizationName: await this.organizationName(input.organizationId),
      preparedBy: input.preparedBy,
      generatedAt: new Date(),
    };

    const bytes =
      composed.format === KitDocumentFormat.PDF
        ? await renderPdf(renderInput)
        : await renderXlsx(renderInput);

    if (bytes.byteLength > MAX_DOCUMENT_BYTES) {
      throw new Error(`Rendered document is ${bytes.byteLength} bytes, over the cap`);
    }

    const stem = toFileStem(composed.spec.fileName || composed.spec.title);
    return { bytes, fileName: `${stem}.${DOCUMENT_FORMATS[composed.format].extension}` };
  }

  private async publish(
    input: GenerateDocumentInput,
    composed: ComposedDocument,
    fileName: string,
    expiresAt: Date,
  ): Promise<void> {
    await runInTenantTransaction(this.prisma, input.organizationId, async (tx) => {
      await tx.kitDocument.update({
        where: { id: input.documentId },
        data: {
          status: KitDocumentStatus.READY,
          format: composed.format,
          title: composed.spec.title,
          fileName,
          expiresAt,
          error: null,
        },
      });
      await tx.kitMessage.update({
        where: { id: input.messageId },
        data: { content: `${input.replyPrefix ?? ''}${composed.spec.reply}` },
      });
    });
  }

  async getDocumentTurn(
    id: string,
    organizationId: string,
    userId: string,
  ): Promise<KitDocumentTurn> {
    const document = await this.findOwnedDocument(id, organizationId, userId);
    if (!document) throw new NotFoundException('Document not found');

    const settled = await this.settleIfStalled(document, organizationId);
    const wasSettled = settled.status !== document.status;

    return {
      messageId: document.messageId,
      content: wasSettled ? FAILED_REPLY : document.message.content,
      document: settled,
    };
  }

  async openDownload(
    id: string,
    organizationId: string,
    userId: string,
  ): Promise<{ bytes: Buffer; fileName: string; contentType: string }> {
    const document = await this.findOwnedDocument(id, organizationId, userId);
    if (!document) throw new NotFoundException('Document not found');

    const stored = this.store.readDocument(id, userId);
    if (!stored) {
      throw new NotFoundException('That file has expired. Ask Kit to build it again.');
    }
    return { bytes: stored.bytes, fileName: stored.fileName, contentType: stored.contentType };
  }

  private async findOwnedDocument(id: string, organizationId: string, userId: string) {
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
          data: { content: `${input.replyPrefix ?? ''}${FAILED_REPLY}` },
        });
      });
    } catch (writeError) {
      this.logger.error(
        `Could not record the failure of document ${input.documentId}`,
        writeError instanceof Error ? writeError.stack : String(writeError),
      );
    }
  }

  private async organizationName(organizationId: string): Promise<string> {
    const organization = await withTenantContext(this.prisma, organizationId).organization.findUnique({
      where: { id: organizationId },
      select: { name: true },
    });
    return organization?.name ?? 'Property Management';
  }
}

function buildPrompt(
  format: KitDocumentFormat,
  retrieved: DatasetResult | null,
  residents: readonly KitResident[],
  perResident: boolean,
): string {
  const records = retrieved
    ? retrieved.rows.length > 0
      ? datasetDirective(retrieved)
      : emptyDatasetDirective(retrieved)
    : '';
  const named = residents.length > 0 ? residentsDirective(residents, perResident) : '';
  return DOCUMENT_SYSTEM_PROMPT + formatDirective(format) + records + named;
}

function toResponse(document: KitDocumentResponse): KitDocumentResponse {
  const { id, status, format, title, fileName, error, expiresAt } = document;
  return { id, status, format, title, fileName, error, expiresAt };
}

function provisionalTitle(instruction: string): string {
  const flat = instruction.trim().replace(/\s+/g, ' ');
  if (!flat) return 'Document';
  if (flat.length <= PROVISIONAL_TITLE_MAX) return flat;
  return `${flat.slice(0, PROVISIONAL_TITLE_MAX - 1).trimEnd()}…`;
}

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

export function toChatRole(role: KitChatRole): ChatMessage['role'] {
  return role === KitChatRole.USER ? 'user' : 'assistant';
}
