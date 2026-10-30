import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Req, Res } from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';
import type { Request, Response } from 'express';

import { openSse, writeSse } from '../../../common/http/sse';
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
  constructor(private readonly kitChat: KitChatService) {}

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
  ): Promise<KitConversationDetail> {
    return this.kitChat.startConversation(toAuthor(session), body.content);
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
      toAuthor(session),
      body.content,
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
  ): Promise<KitChatMessageResponse> {
    return this.kitChat.sendMessage(id, toAuthor(session), body.content);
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
      toAuthor(session),
      body.content,
      (event) => writeKitStream(response, event),
      abortOnClose(request),
    );
    endIfOpen(response);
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

function toAuthor(session: UserSession): KitChatAuthor {
  return { id: session.user.id, name: session.user.name };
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
