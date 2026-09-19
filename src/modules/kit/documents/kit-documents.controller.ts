import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Res } from '@nestjs/common';
import { OrgRoles, Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';
import type { Response } from 'express';

import { TenantPrismaService } from '../../../core/database/tenant-prisma.service';
import { KitMessageDTO } from '../chat/kit-chat.dto';
import { KitChatAuthor, KitChatMessageResponse, KitChatService } from '../chat/kit-chat.service';
import { KitDocumentService, KitDocumentTurn } from './kit-document.service';

@Controller()
@OrgRoles(['owner', 'admin', 'member'])
export class KitDocumentsController {
  constructor(
    private readonly kitDocuments: KitDocumentService,
    private readonly kitChat: KitChatService,
    private readonly tenantPrisma: TenantPrismaService,
  ) {}

  @Get('kit/documents/:id')
  async getDocumentTurn(
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
  ): Promise<KitDocumentTurn> {
    return this.kitDocuments.getDocumentTurn(id, this.tenantPrisma.organizationId, session.user.id);
  }

  @Post('kit/documents/:id/refine')
  async refineDocument(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: KitMessageDTO,
    @Session() session: UserSession,
  ): Promise<KitChatMessageResponse> {
    return this.kitChat.refineDocument(id, toAuthor(session), body.content);
  }

  @Get('kit/documents/:id/download')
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

function toAuthor(session: UserSession): KitChatAuthor {
  return { id: session.user.id, name: session.user.name };
}
