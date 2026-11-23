import type { Readable } from 'node:stream';

import { Injectable, NotFoundException } from '@nestjs/common';
import { AuditAction, AuditTargetType, Prisma, ResidentDocument } from '@prisma/client';

import { dateOnlyToday } from '../../common/utils/date.util';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { AuditActor, AuditEventsService } from '../audit-events/audit-events.service';
import { activeLeaseFilter } from '../leases/lease-filters.util';
import { UploadResidentDocumentDTO } from './dto/upload-resident-document.dto';

export interface ResidentDocumentResponse {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  label: string | null;
  createdAt: Date;
}

export interface OpenedResidentDocument {
  stream: Readable;
  mimeType: string;
  fileName: string;
  sizeBytes: number;
}

export function toResidentDocumentResponse(document: ResidentDocument): ResidentDocumentResponse {
  return {
    id: document.id,
    fileName: document.fileName,
    mimeType: document.mimeType,
    sizeBytes: document.sizeBytes,
    label: document.label,
    createdAt: document.createdAt,
  };
}

@Injectable()
export class ResidentDocumentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantPrisma: TenantPrismaService,
    private readonly storage: R2StorageService,
    private readonly propertyScope: PropertyScopeService,
    private readonly audit: AuditEventsService,
  ) {}

  async uploadResidentDocument(
    residentId: string,
    body: UploadResidentDocumentDTO,
    file: Express.Multer.File,
    actor: AuditActor,
  ): Promise<ResidentDocumentResponse> {
    const resident = await this.tenantPrisma.client.resident.findFirst({
      where: { id: residentId, isArchived: false },
      select: { id: true },
    });
    if (!resident) throw new NotFoundException('Tenant not found');
    await this.propertyScope.assertResident(residentId);

    const fileKey = await this.storage.uploadObject(file, 'resident-documents');
    try {
      const document = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
        const created = await tx.residentDocument.create({
          data: {
            organizationId: this.tenantPrisma.organizationId,
            residentId,
            fileKey,
            fileName: file.originalname,
            mimeType: file.mimetype,
            sizeBytes: file.size,
            label: body.label?.trim() || null,
          },
        });
        await this.audit.record(tx, {
          organizationId: this.tenantPrisma.organizationId,
          action: AuditAction.RESIDENT_DOCUMENT_UPLOADED,
          actor,
          target: { type: AuditTargetType.RESIDENT_DOCUMENT, id: created.id, label: documentLabel(created) },
          propertyId: await this.propertyIdForResident(tx, residentId),
          after: documentSnapshot(created),
        });
        return created;
      });
      return toResidentDocumentResponse(document);
    } catch (error) {
      await this.storage.deleteObject(fileKey);
      throw error;
    }
  }

  /**
   * Writes the view or download, then streams the bytes. A failed insert
   * returns nothing: the object is read only after the event is stored.
   */
  async openResidentDocument(
    id: string,
    actor: AuditActor,
    download: boolean,
  ): Promise<OpenedResidentDocument> {
    const document = await this.tenantPrisma.client.residentDocument.findFirst({ where: { id } });
    if (!document) throw new NotFoundException('Document not found');
    await this.propertyScope.assertResident(document.residentId);

    await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      await this.audit.record(tx, {
        organizationId: this.tenantPrisma.organizationId,
        action: download ? AuditAction.RESIDENT_DOCUMENT_DOWNLOADED : AuditAction.RESIDENT_DOCUMENT_VIEWED,
        actor,
        target: { type: AuditTargetType.RESIDENT_DOCUMENT, id: document.id, label: documentLabel(document) },
        propertyId: await this.propertyIdForResident(tx, document.residentId),
        after: documentSnapshot(document),
      });
    });

    const object = await this.storage.getObject(document.fileKey);
    if (!object) throw new NotFoundException('Document not found');
    return {
      stream: object.stream,
      mimeType: document.mimeType,
      fileName: document.fileName,
      sizeBytes: document.sizeBytes,
    };
  }

  async deleteResidentDocument(id: string, actor: AuditActor): Promise<ResidentDocumentResponse> {
    const existing = await this.tenantPrisma.client.residentDocument.findFirst({ where: { id } });
    if (!existing) throw new NotFoundException('Document not found');
    await this.propertyScope.assertResident(existing.residentId);

    await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      await tx.residentDocument.delete({ where: { id } });
      await this.audit.record(tx, {
        organizationId: this.tenantPrisma.organizationId,
        action: AuditAction.RESIDENT_DOCUMENT_DELETED,
        actor,
        target: { type: AuditTargetType.RESIDENT_DOCUMENT, id: existing.id, label: documentLabel(existing) },
        propertyId: await this.propertyIdForResident(tx, existing.residentId),
        before: documentSnapshot(existing),
        after: { status: 'Deleted' },
      });
    });
    await this.storage.deleteObject(existing.fileKey);
    return toResidentDocumentResponse(existing);
  }

  /** The active lease's property, or null when the tenant is not in one. */
  private async propertyIdForResident(tx: Prisma.TransactionClient, residentId: string): Promise<string | null> {
    const lease = await tx.lease.findFirst({
      where: { residentId, ...activeLeaseFilter(dateOnlyToday()) },
      select: { unit: { select: { propertyId: true } } },
    });
    return lease?.unit.propertyId ?? null;
  }
}

export function documentContentDisposition(fileName: string, download: boolean): string {
  const cleaned = fileName.replace(/[\r\n"]/g, '');
  return `${download ? 'attachment' : 'inline'}; filename="${cleaned}"`;
}

function documentLabel(document: { label: string | null; fileName: string }): string {
  return document.label?.trim() || document.fileName;
}

function documentSnapshot(document: { label: string | null; fileName: string }): Prisma.InputJsonObject {
  return { label: document.label, fileName: document.fileName };
}
