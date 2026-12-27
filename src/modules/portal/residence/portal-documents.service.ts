import { Injectable, NotFoundException } from '@nestjs/common';
import { AuditAction, AuditTargetType, Prisma } from '@prisma/client';

import { PrismaService } from '../../../core/database/prisma.service';
import { runInTenantTransaction } from '../../../core/database/tenant-context';
import { TenantPrismaService } from '../../../core/database/tenant-prisma.service';
import { AuditEventsService } from '../../audit-events/audit-events.service';
import { residencePropertyId } from '../../privacy/privacy-consents.service';
import {
  documentLabel,
  documentSnapshot,
  OpenedResidentDocument,
} from '../../residents/resident-documents.service';
import type { PortalAccountContext } from '../portal-session.service';

/** A file staff shared with the resident. */
export interface PortalDocumentResponse {
  id: string;
  fileName: string;
  label: string | null;
  mimeType: string;
  sizeBytes: number;
  sharedAt: Date | null;
}

const PORTAL_DOCUMENT_SELECT = {
  id: true,
  fileName: true,
  label: true,
  mimeType: true,
  sizeBytes: true,
  sharedAt: true,
} satisfies Prisma.ResidentDocumentSelect;

/** The only documents a resident can reach: their own, and shared. Every portal read goes through it. */
function sharedWith(ctx: PortalAccountContext): Prisma.ResidentDocumentWhereInput {
  return { residentId: ctx.residentId, sharedAt: { not: null } };
}

@Injectable()
export class PortalDocumentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantPrisma: TenantPrismaService,
    private readonly audit: AuditEventsService,
  ) {}

  async getDocuments(ctx: PortalAccountContext): Promise<PortalDocumentResponse[]> {
    return this.tenantPrisma.client.residentDocument.findMany({
      where: sharedWith(ctx),
      select: PORTAL_DOCUMENT_SELECT,
      orderBy: [{ sharedAt: 'desc' }, { id: 'asc' }],
    });
  }

  /**
   * Records the view or download and returns the object to stream. Another
   * resident's file and an unshared one answer the same 404 as a missing one.
   */
  async openDocument(ctx: PortalAccountContext, id: string, download: boolean): Promise<OpenedResidentDocument> {
    return runInTenantTransaction(this.prisma, ctx.organizationId, async (tx) => {
      const document = await tx.residentDocument.findFirst({
        where: { id, ...sharedWith(ctx) },
        select: { id: true, fileKey: true, fileName: true, label: true },
      });
      if (!document) throw new NotFoundException('Document not found');

      await this.audit.record(tx, {
        organizationId: ctx.organizationId,
        action: download ? AuditAction.RESIDENT_DOCUMENT_DOWNLOADED : AuditAction.RESIDENT_DOCUMENT_VIEWED,
        actor: { id: ctx.userId, name: `${ctx.firstName} ${ctx.lastName}`.trim(), email: ctx.email },
        target: { type: AuditTargetType.RESIDENT_DOCUMENT, id: document.id, label: documentLabel(document) },
        propertyId: await residencePropertyId(tx, ctx.residentId),
        after: documentSnapshot(document),
      });
      return { fileKey: document.fileKey, fileName: document.fileName };
    });
  }
}
