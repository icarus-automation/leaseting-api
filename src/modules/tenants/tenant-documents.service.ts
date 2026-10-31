import { Injectable, NotFoundException } from '@nestjs/common';
import { TenantDocument } from '@prisma/client';

import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { UploadTenantDocumentDTO } from './dto/upload-tenant-document.dto';

export interface TenantDocumentResponse {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  label: string | null;
  url: string;
  createdAt: Date;
}

export function toTenantDocumentResponse(
  document: TenantDocument,
  storage: R2StorageService,
): TenantDocumentResponse {
  return {
    id: document.id,
    fileName: document.fileName,
    mimeType: document.mimeType,
    sizeBytes: document.sizeBytes,
    label: document.label,
    url: storage.publicUrl(document.fileKey),
    createdAt: document.createdAt,
  };
}

@Injectable()
export class TenantDocumentsService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly storage: R2StorageService,
    private readonly propertyScope: PropertyScopeService,
  ) {}

  async uploadTenantDocument(
    tenantId: string,
    body: UploadTenantDocumentDTO,
    file: Express.Multer.File,
  ): Promise<TenantDocumentResponse> {
    const tenant = await this.tenantPrisma.client.tenant.findFirst({
      where: { id: tenantId, isArchived: false },
      select: { id: true },
    });
    if (!tenant) throw new NotFoundException('Tenant not found');
    await this.propertyScope.assertTenant(tenantId);

    const fileKey = await this.storage.uploadObject(file, 'tenant-documents');
    try {
      const document = await this.tenantPrisma.client.tenantDocument.create({
        data: {
          organizationId: this.tenantPrisma.organizationId,
          tenantId,
          fileKey,
          fileName: file.originalname,
          mimeType: file.mimetype,
          sizeBytes: file.size,
          label: body.label?.trim() || null,
        },
      });
      return toTenantDocumentResponse(document, this.storage);
    } catch (error) {
      await this.storage.deleteObject(fileKey);
      throw error;
    }
  }

  async deleteTenantDocument(id: string): Promise<TenantDocumentResponse> {
    const existing = await this.tenantPrisma.client.tenantDocument.findFirst({ where: { id } });
    if (!existing) throw new NotFoundException('Document not found');
    await this.propertyScope.assertTenant(existing.tenantId);

    await this.tenantPrisma.client.tenantDocument.delete({ where: { id } });
    await this.storage.deleteObject(existing.fileKey);
    return toTenantDocumentResponse(existing, this.storage);
  }
}
