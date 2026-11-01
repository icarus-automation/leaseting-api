import {
  Body,
  Controller,
  Delete,
  Param,
  ParseUUIDPipe,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';

import { buildDocumentUploadPipe } from '../../common/pipes/document-upload.pipe';
import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { UploadResidentDocumentDTO } from './dto/upload-resident-document.dto';
import { ResidentDocumentResponse, ResidentDocumentsService } from './resident-documents.service';

@Controller()
export class ResidentDocumentsController {
  constructor(private readonly residentDocumentsService: ResidentDocumentsService) {}

  @Post('residents/:residentId/documents')
  @RequirePermission('residents:manage')
  @UseInterceptors(FileInterceptor('file'))
  async uploadResidentDocument(
    @Param('residentId', ParseUUIDPipe) residentId: string,
    @Body() body: UploadResidentDocumentDTO,
    @UploadedFile(buildDocumentUploadPipe()) file: Express.Multer.File,
  ): Promise<ResidentDocumentResponse> {
    return this.residentDocumentsService.uploadResidentDocument(residentId, body, file);
  }

  @Delete('resident-documents/:id')
  @RequirePermission('residents:manage')
  async deleteResidentDocument(@Param('id', ParseUUIDPipe) id: string): Promise<ResidentDocumentResponse> {
    return this.residentDocumentsService.deleteResidentDocument(id);
  }
}
