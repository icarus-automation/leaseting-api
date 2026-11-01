import { Injectable, NotFoundException } from '@nestjs/common';
import { ResidentDocument } from '@prisma/client';

import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { UploadResidentDocumentDTO } from './dto/upload-resident-document.dto';

export interface ResidentDocumentResponse {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  label: string | null;
  url: string;
  createdAt: Date;
}

export function toResidentDocumentResponse(
  document: ResidentDocument,
  storage: R2StorageService,
): ResidentDocumentResponse {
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
export class ResidentDocumentsService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly storage: R2StorageService,
    private readonly propertyScope: PropertyScopeService,
  ) {}

  async uploadResidentDocument(
    residentId: string,
    body: UploadResidentDocumentDTO,
    file: Express.Multer.File,
  ): Promise<ResidentDocumentResponse> {
    const resident = await this.tenantPrisma.client.resident.findFirst({
      where: { id: residentId, isArchived: false },
      select: { id: true },
    });
    if (!resident) throw new NotFoundException('Tenant not found');
    await this.propertyScope.assertResident(residentId);

    const fileKey = await this.storage.uploadObject(file, 'resident-documents');
    try {
      const document = await this.tenantPrisma.client.residentDocument.create({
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
      return toResidentDocumentResponse(document, this.storage);
    } catch (error) {
      await this.storage.deleteObject(fileKey);
      throw error;
    }
  }

  async deleteResidentDocument(id: string): Promise<ResidentDocumentResponse> {
    const existing = await this.tenantPrisma.client.residentDocument.findFirst({ where: { id } });
    if (!existing) throw new NotFoundException('Document not found');
    await this.propertyScope.assertResident(existing.residentId);

    await this.tenantPrisma.client.residentDocument.delete({ where: { id } });
    await this.storage.deleteObject(existing.fileKey);
    return toResidentDocumentResponse(existing, this.storage);
  }
}
