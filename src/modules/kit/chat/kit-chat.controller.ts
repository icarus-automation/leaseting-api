import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Req, Res } from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';
import type { Request, Response } from 'express';

import { openSse, writeSse } from '../../../common/http/sse';
import { AccessContextService, type RequestWithSession } from '../../../core/auth/access-context.service';
import { RequirePermission } from '../../../core/auth/require-permission.decorator';
import { KitMessageDTO } from './kit-chat.dto';
import type { KitStreamEvent } from './kit-chat-stream';
import {
  KitChatAuthor,
  KitChatMessageResponse,
  KitChatService,
  KitConversationDetail,
  KitConversationSummary,
} from './kit-chat.service';

@Controller()
export class KitChatController {
  constructor(
    private readonly kitChat: KitChatService,
    private readonly accessContext: AccessContextService,
  ) {}

  @Get('kit/conversations')
  @RequirePermission('kit:use')
  async listConversations(@Session() session: UserSession): Promise<KitConversationSummary[]> {
    return this.kitChat.listConversations(session.user.id);
  }

  @Post('kit/conversations')
  @RequirePermission('kit:use')
  async startConversation(
    @Body() body: KitMessageDTO,
    @Session() session: UserSession,
    @Req() request: Request,
  ): Promise<KitConversationDetail> {
    return this.kitChat.startConversation(await this.authorOf(session, request), body);
  }

  @Post('kit/conversations/stream')
  @RequirePermission('kit:use')
  async startConversationStream(
    @Body() body: KitMessageDTO,
    @Session() session: UserSession,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    await this.kitChat.startConversationStream(
      await this.authorOf(session, request),
      body,
      (event) => writeKitStream(response, event),
      abortOnClose(request),
    );
    endIfOpen(response);
  }

  @Get('kit/conversations/:id')
  @RequirePermission('kit:use')
  async getConversation(
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
  ): Promise<KitConversationDetail> {
    return this.kitChat.getConversation(id, session.user.id);
  }

  @Post('kit/conversations/:id/messages')
  @RequirePermission('kit:use')
  async sendMessage(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: KitMessageDTO,
    @Session() session: UserSession,
    @Req() request: Request,
  ): Promise<KitChatMessageResponse> {
    return this.kitChat.sendMessage(id, await this.authorOf(session, request), body);
  }

  @Post('kit/conversations/:id/messages/stream')
  @RequirePermission('kit:use')
  async sendMessageStream(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: KitMessageDTO,
    @Session() session: UserSession,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    await this.kitChat.sendMessageStream(
      id,
      await this.authorOf(session, request),
      body,
      (event) => writeKitStream(response, event),
      abortOnClose(request),
    );
    endIfOpen(response);
  }

  /** Who is asking, with the permissions that decide which app pages Kit may link. */
  private async authorOf(session: UserSession, request: Request): Promise<KitChatAuthor> {
    const { permissions } = await this.accessContext.resolve(request as RequestWithSession);
    return { id: session.user.id, name: session.user.name, permissions };
  }

  @Delete('kit/conversations/:id')
  @RequirePermission('kit:use')
  @HttpCode(204)
  async deleteConversation(
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
  ): Promise<void> {
    return this.kitChat.deleteConversation(id, session.user.id);
  }
}

function writeKitStream(response: Response, event: KitStreamEvent): void {
  if (!response.headersSent) openSse(response);
  writeSse(response, event.event, event.data);
}

function abortOnClose(request: Request): AbortSignal {
  const abort = new AbortController();
  request.on('close', () => abort.abort());
  return abort.signal;
}

function endIfOpen(response: Response): void {
  if (response.headersSent && !response.writableEnded) response.end();
}
