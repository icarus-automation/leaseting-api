import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Req, Res } from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';
import type { Request, Response } from 'express';

import { AccessContextService, type RequestWithSession } from '../../../core/auth/access-context.service';
import { RequirePermission } from '../../../core/auth/require-permission.decorator';
import { TenantPrismaService } from '../../../core/database/tenant-prisma.service';
import { KitMessageDTO } from '../chat/kit-chat.dto';
import { KitChatMessageResponse, KitChatService } from '../chat/kit-chat.service';
import { KitDocumentService, KitDocumentTurn } from './kit-document.service';

@Controller()
export class KitDocumentsController {
  constructor(
    private readonly kitDocuments: KitDocumentService,
    private readonly kitChat: KitChatService,
    private readonly tenantPrisma: TenantPrismaService,
    private readonly accessContext: AccessContextService,
  ) {}

  @Get('kit/documents/:id')
  @RequirePermission('kit:use')
  async getDocumentTurn(
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
  ): Promise<KitDocumentTurn> {
    return this.kitDocuments.getDocumentTurn(id, this.tenantPrisma.organizationId, session.user.id);
  }

  @Post('kit/documents/:id/refine')
  @RequirePermission('kit:use')
  async refineDocument(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: KitMessageDTO,
    @Session() session: UserSession,
    @Req() request: Request,
  ): Promise<KitChatMessageResponse> {
    const { permissions } = await this.accessContext.resolve(request as RequestWithSession);
    return this.kitChat.refineDocument(id, { id: session.user.id, name: session.user.name, permissions }, body.content);
  }

  @Get('kit/documents/:id/download')
  @RequirePermission('kit:use')
  async downloadDocument(
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
    @Res() response: Response,
  ): Promise<void> {
    const file = await this.kitDocuments.openDownload(
      id,
      this.tenantPrisma.organizationId,
      session.user.id,
    );
    response.setHeader('Content-Type', file.contentType);
    response.setHeader('Content-Length', file.bytes.byteLength.toString());
    response.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    response.end(file.bytes);
  }
}
