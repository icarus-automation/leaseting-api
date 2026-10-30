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
import { UploadTenantDocumentDTO } from './dto/upload-tenant-document.dto';
import { TenantDocumentResponse, TenantDocumentsService } from './tenant-documents.service';

@Controller()
export class TenantDocumentsController {
  constructor(private readonly tenantDocumentsService: TenantDocumentsService) {}

  @Post('tenants/:tenantId/documents')
  @RequirePermission('tenants:manage')
  @UseInterceptors(FileInterceptor('file'))
  async uploadTenantDocument(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Body() body: UploadTenantDocumentDTO,
    @UploadedFile(buildDocumentUploadPipe()) file: Express.Multer.File,
  ): Promise<TenantDocumentResponse> {
    return this.tenantDocumentsService.uploadTenantDocument(tenantId, body, file);
  }

  @Delete('tenant-documents/:id')
  @RequirePermission('tenants:manage')
  async deleteTenantDocument(@Param('id', ParseUUIDPipe) id: string): Promise<TenantDocumentResponse> {
    return this.tenantDocumentsService.deleteTenantDocument(id);
  }
}
