import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import { buildDocumentUploadPipe } from '../../common/pipes/document-upload.pipe';
import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { toAuditActor } from '../members/member-records';
import { OpenResidentDocumentQueryDTO } from './dto/open-resident-document.query';
import { UploadResidentDocumentDTO } from './dto/upload-resident-document.dto';
import {
  documentContentDisposition,
  ResidentDocumentResponse,
  ResidentDocumentsService,
} from './resident-documents.service';

@Controller()
export class ResidentDocumentsController {
  constructor(private readonly residentDocumentsService: ResidentDocumentsService) {}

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

  @Get('resident-documents/:id/file')
  @RequirePermission('residents:view_documents')
  async openResidentDocument(
    @Session() session: UserSession,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: OpenResidentDocumentQueryDTO,
  ): Promise<StreamableFile> {
    const opened = await this.residentDocumentsService.openResidentDocument(
      id,
      toAuditActor(session),
      query.download === true,
    );
    return new StreamableFile(opened.stream, {
      type: opened.mimeType,
      disposition: documentContentDisposition(opened.fileName, query.download === true),
      length: opened.sizeBytes,
    });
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
