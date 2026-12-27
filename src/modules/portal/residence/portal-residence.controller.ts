import { Controller, Get, Param, ParseUUIDPipe, Query, Res } from '@nestjs/common';
import type { Response } from 'express';

import { streamPrivateObject } from '../../../common/utils/private-object.util';
import { AllowAudience } from '../../../core/auth/allow-audience.decorator';
import { R2StorageService } from '../../../core/storage/r2-storage.service';
import { OpenResidentDocumentQueryDTO } from '../../residents/dto/open-resident-document.query';
import { documentContentDisposition } from '../../residents/resident-documents.service';
import { PortalSessionService } from '../portal-session.service';
import { PortalDocumentResponse, PortalDocumentsService } from './portal-documents.service';
import { PortalContactResponse, PortalLeaseResponse, PortalResidenceService } from './portal-residence.service';

@Controller('portal')
@AllowAudience('resident')
export class PortalResidenceController {
  constructor(
    private readonly residence: PortalResidenceService,
    private readonly documents: PortalDocumentsService,
    private readonly portalSession: PortalSessionService,
    private readonly storage: R2StorageService,
  ) {}

  /** The terms of the resident's active leases. */
  @Get('leases')
  async getLeases(): Promise<PortalLeaseResponse[]> {
    const ctx = await this.portalSession.requireAccount();
    return this.residence.getLeases(ctx);
  }

  /** The office and the resident's own property: phone, email, address, and hours. */
  @Get('contact')
  async getContact(): Promise<PortalContactResponse> {
    const ctx = await this.portalSession.requireAccount();
    return this.residence.getContact(ctx);
  }

  /** The resident's own documents that staff shared with them, latest first. */
  @Get('documents')
  async getDocuments(): Promise<PortalDocumentResponse[]> {
    const ctx = await this.portalSession.requireAccount();
    return this.documents.getDocuments(ctx);
  }

  /** The file. 404 unless it is this resident's and shared right now. */
  @Get('documents/:id/file')
  async openDocument(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: OpenResidentDocumentQueryDTO,
    @Res() res: Response,
  ): Promise<void> {
    const ctx = await this.portalSession.requireAccount();
    const download = query.download === true;
    const opened = await this.documents.openDocument(ctx, id, download);
    await streamPrivateObject(this.storage, opened.fileKey, res, {
      'Content-Disposition': documentContentDisposition(opened.fileName, download),
    });
  }
}
