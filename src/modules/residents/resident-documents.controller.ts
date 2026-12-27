import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';
import type { Response } from 'express';

import { buildDocumentUploadPipe } from '../../common/pipes/document-upload.pipe';
import { streamPrivateObject } from '../../common/utils/private-object.util';
import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { toAuditActor } from '../members/member-records';
import { OpenResidentDocumentQueryDTO } from './dto/open-resident-document.query';
import { ShareResidentDocumentDTO } from './dto/share-resident-document.dto';
import { UploadResidentDocumentDTO } from './dto/upload-resident-document.dto';
import {
  documentContentDisposition,
  ResidentDocumentResponse,
  ResidentDocumentsService,
} from './resident-documents.service';

@Controller()
export class ResidentDocumentsController {
  constructor(
    private readonly residentDocumentsService: ResidentDocumentsService,
    private readonly storage: R2StorageService,
  ) {}

  @Post('residents/:residentId/documents')
  @RequirePermission('residents:manage')
  @UseInterceptors(FileInterceptor('file'))
  async uploadResidentDocument(
    @Session() session: UserSession,
    @Param('residentId', ParseUUIDPipe) residentId: string,
    @Body() body: UploadResidentDocumentDTO,
    @UploadedFile(buildDocumentUploadPipe()) file: Express.Multer.File,
  ): Promise<ResidentDocumentResponse> {
    return this.residentDocumentsService.uploadResidentDocument(residentId, body, file, toAuditActor(session));
  }

  /**
   * Streams through `@Res()` like the other private files. Returning a
   * StreamableFile let the response envelope wrap the stream and fail with a 500.
   */
  @Get('resident-documents/:id/file')
  @RequirePermission('residents:view_documents')
  async openResidentDocument(
    @Session() session: UserSession,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: OpenResidentDocumentQueryDTO,
    @Res() res: Response,
  ): Promise<void> {
    const download = query.download === true;
    const opened = await this.residentDocumentsService.openResidentDocument(id, toAuditActor(session), download);
    await streamPrivateObject(this.storage, opened.fileKey, res, {
      'Content-Disposition': documentContentDisposition(opened.fileName, download),
    });
  }

  /** Whether the document's own tenant can open it in Residence Care. Every upload starts unshared. */
  @Patch('resident-documents/:id/sharing')
  @RequirePermission('residents:manage')
  async setResidentDocumentShared(
    @Session() session: UserSession,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ShareResidentDocumentDTO,
  ): Promise<ResidentDocumentResponse> {
    return this.residentDocumentsService.setResidentDocumentShared(id, body.shared, toAuditActor(session));
  }

  @Delete('resident-documents/:id')
  @RequirePermission('residents:manage')
  async deleteResidentDocument(
    @Session() session: UserSession,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ResidentDocumentResponse> {
    return this.residentDocumentsService.deleteResidentDocument(id, toAuditActor(session));
  }
}
