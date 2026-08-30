import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { OrgRoles, Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';
import type { Response } from 'express';

import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { KitDocumentService, KitDocumentTurn } from './documents/kit-document.service';
import { GridQueryDTO } from './dto/grid-query.dto';
import { KitMessageDTO } from './dto/kit-chat.dto';
import {
  KitChatAuthor,
  KitChatMessageResponse,
  KitChatService,
  KitConversationDetail,
  KitConversationSummary,
} from './kit-chat.service';
import { KitRulesService, KitRunResult } from './kit-rules.service';
import { KitUsageReport, KitUsageService } from './kit-usage.service';
import { KitEventResponse, KitService } from './kit.service';
import { GridQueryResult, KitQueryService } from './query/kit-query.service';

/**
 * Kit's HTTP surface: the notifications the nightly sweep produced, and the
 * saved conversations behind the Ask Kit page. Org scoping is automatic via
 * RLS; conversation ownership is additionally checked against the session
 * user, because a transcript is private to whoever held it.
 */
@Controller()
@OrgRoles(['owner', 'admin', 'member'])
export class KitController {
  constructor(
    private readonly kitService: KitService,
    private readonly kitChat: KitChatService,
    private readonly kitRules: KitRulesService,
    private readonly kitDocuments: KitDocumentService,
    private readonly kitUsage: KitUsageService,
    private readonly kitQuery: KitQueryService,
    private readonly tenantPrisma: TenantPrismaService,
  ) {}

  /**
   * A sentence typed over a data grid, as that grid's filters.
   *
   * POST rather than GET because the sentence is the request body and a filter
   * bar should not put a manager's phrasing into access logs and browser
   * history. Nothing is persisted and nothing is applied — the client gets
   * chips back and decides what to run.
   */
  @Post('kit/grid-query')
  @HttpCode(200)
  async parseGridQuery(@Body() body: GridQueryDTO): Promise<GridQueryResult> {
    return this.kitQuery.parseGridQuery(body.grid, body.text);
  }

  @Get('kit/events')
  async getActiveEvents(): Promise<KitEventResponse[]> {
    return this.kitService.getActiveEvents();
  }

  /** What Kit has cost this organization, and what has been failing. */
  @Get('kit/usage')
  async getUsage(@Query('days') days?: string): Promise<KitUsageReport> {
    return this.kitUsage.getReport(days ? Number(days) : undefined);
  }

  /**
   * Findings the user waved off that are still true. Kept off /events so the
   * dashboard's own list stays exactly what needs attention now.
   */
  @Get('kit/events/set-aside')
  async getSetAsideEvents(): Promise<KitEventResponse[]> {
    return this.kitService.getSetAsideEvents();
  }

  @Patch('kit/events/:id/dismiss')
  async dismissEvent(
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
  ): Promise<KitEventResponse> {
    return this.kitService.dismissEvent(id, session.user.id);
  }

  @Patch('kit/events/:id/restore')
  async restoreEvent(@Param('id', ParseUUIDPipe) id: string): Promise<KitEventResponse> {
    return this.kitService.restoreEvent(id);
  }

  @Get('kit/conversations')
  async listConversations(@Session() session: UserSession): Promise<KitConversationSummary[]> {
    return this.kitChat.listConversations(session.user.id);
  }

  @Post('kit/conversations')
  async startConversation(
    @Body() body: KitMessageDTO,
    @Session() session: UserSession,
  ): Promise<KitConversationDetail> {
    return this.kitChat.startConversation(toAuthor(session), body.content);
  }

  @Get('kit/conversations/:id')
  async getConversation(
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
  ): Promise<KitConversationDetail> {
    return this.kitChat.getConversation(id, session.user.id);
  }

  @Post('kit/conversations/:id/messages')
  async sendMessage(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: KitMessageDTO,
    @Session() session: UserSession,
  ): Promise<KitChatMessageResponse> {
    return this.kitChat.sendMessage(id, toAuthor(session), body.content);
  }

  @Delete('kit/conversations/:id')
  @HttpCode(204)
  async deleteConversation(
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
  ): Promise<void> {
    return this.kitChat.deleteConversation(id, session.user.id);
  }

  /**
   * Polled by the chat card while a `/document` turn is still generating.
   * Cheap by design — one indexed row read, no model call. Returns the whole
   * turn because Kit's reply lands at the same moment the file does.
   */
  @Get('kit/documents/:id')
  async getDocumentTurn(
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
  ): Promise<KitDocumentTurn> {
    return this.kitDocuments.getDocumentTurn(id, this.tenantPrisma.organizationId, session.user.id);
  }

  /**
   * "That, but also X." Builds a second document from the first request plus
   * the change, so a small correction is not a retyped request.
   */
  @Post('kit/documents/:id/refine')
  async refineDocument(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: KitMessageDTO,
    @Session() session: UserSession,
  ): Promise<KitChatMessageResponse> {
    return this.kitChat.refineDocument(id, toAuthor(session), body.content);
  }

  /**
   * Streams the generated file. Authenticated like the SOA download rather
   * than served through the anonymous media proxy: these are built from
   * whatever the user pasted into chat, and the bytes never reach storage.
   */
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

  /** Manual trigger for the nightly sweep — same idempotent run. */
  @Post('kit/sweep')
  async runSweep(): Promise<KitRunResult> {
    return this.kitRules.runForOrganization(this.tenantPrisma.organizationId);
  }
}

/** Kit signs documents with the asker's name, so both fields travel together. */
function toAuthor(session: UserSession): KitChatAuthor {
  return { id: session.user.id, name: session.user.name };
}
