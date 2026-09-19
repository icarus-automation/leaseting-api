import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { OrgRoles, Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import { KitMessageDTO } from './kit-chat.dto';
import {
  KitChatAuthor,
  KitChatMessageResponse,
  KitChatService,
  KitConversationDetail,
  KitConversationSummary,
} from './kit-chat.service';

@Controller()
@OrgRoles(['owner', 'admin', 'member'])
export class KitChatController {
  constructor(private readonly kitChat: KitChatService) {}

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
}

function toAuthor(session: UserSession): KitChatAuthor {
  return { id: session.user.id, name: session.user.name };
}
