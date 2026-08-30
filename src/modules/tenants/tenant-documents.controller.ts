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
import { OrgRoles } from '@thallesp/nestjs-better-auth';
import { FileInterceptor } from '@nestjs/platform-express';

import { buildDocumentUploadPipe } from '../../common/pipes/document-upload.pipe';
import { UploadTenantDocumentDTO } from './dto/upload-tenant-document.dto';
import { TenantDocumentResponse, TenantDocumentsService } from './tenant-documents.service';

// Nested create under the owning tenant, flat delete — same URL shape as floors.
@Controller()
@OrgRoles(['owner', 'admin', 'member'])
export class TenantDocumentsController {
  constructor(private readonly tenantDocumentsService: TenantDocumentsService) {}

  // multipart/form-data; required `file` field (pdf or image, ≤10 MB).
  @Post('tenants/:tenantId/documents')
  @UseInterceptors(FileInterceptor('file'))
  async uploadTenantDocument(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Body() body: UploadTenantDocumentDTO,
    @UploadedFile(buildDocumentUploadPipe()) file: Express.Multer.File,
  ): Promise<TenantDocumentResponse> {
    return this.tenantDocumentsService.uploadTenantDocument(tenantId, body, file);
  }

  @Delete('tenant-documents/:id')
  async deleteTenantDocument(@Param('id', ParseUUIDPipe) id: string): Promise<TenantDocumentResponse> {
    return this.tenantDocumentsService.deleteTenantDocument(id);
  }
}
