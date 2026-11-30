import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { AllowAnonymous, Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';
import type { Request } from 'express';

import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { AcceptInvitationDTO } from './dto/accept-invitation.dto';
import { CreateInvitationDTO } from './dto/create-invitation.dto';
import { InvitationTokenDTO } from './dto/invitation-token.dto';
import {
  AcceptedInvitationResponse,
  InvitationCaller,
  InvitationPreviewResponse,
  InvitationResponse,
  InvitationsService,
} from './invitations.service';
import { toAuditActor } from './member-records';

@Controller('invitations')
export class InvitationsController {
  constructor(private readonly invitationsService: InvitationsService) {}

  @Get()
  @RequirePermission('members:view')
  async getPendingInvitations(): Promise<InvitationResponse[]> {
    return this.invitationsService.getPendingInvitations();
  }

  @Post()
  @RequirePermission('members:invite')
  async createInvitation(
    @Body() body: CreateInvitationDTO,
    @Session() session: UserSession,
    @Req() request: Request,
  ): Promise<InvitationResponse> {
    return this.invitationsService.createInvitation(toAuditActor(session), body, request.headers);
  }

  @Post(':invitationId/resend')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('members:invite')
  async resendInvitation(
    @Param('invitationId', ParseUUIDPipe) invitationId: string,
    @Session() session: UserSession,
  ): Promise<InvitationResponse> {
    return this.invitationsService.resendInvitation(toAuditActor(session), invitationId);
  }

  @Post(':invitationId/revoke')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('members:invite')
  async revokeInvitation(
    @Param('invitationId', ParseUUIDPipe) invitationId: string,
    @Session() session: UserSession,
    @Req() request: Request,
  ): Promise<InvitationResponse> {
    return this.invitationsService.revokeInvitation(toAuditActor(session), invitationId, request.headers);
  }

  // Public: the emailed token is the credential. POST keeps it out of access logs.
  // A session, when the browser has one, only tells whether it is the invitee's.
  @Post('preview')
  @HttpCode(HttpStatus.OK)
  @AllowAnonymous()
  async previewInvitation(
    @Body() body: InvitationTokenDTO,
    @Session() session: UserSession | null,
  ): Promise<InvitationPreviewResponse> {
    return this.invitationsService.previewInvitation(body.token, callerOf(session));
  }

  // Public too: a caller signed in as the invited email joins without a password.
  @Post('accept')
  @AllowAnonymous()
  async acceptInvitation(
    @Body() body: AcceptInvitationDTO,
    @Session() session: UserSession | null,
  ): Promise<AcceptedInvitationResponse> {
    return this.invitationsService.acceptInvitation(body, callerOf(session));
  }
}

function callerOf(session: UserSession | null | undefined): InvitationCaller | null {
  return session?.user?.id ? { id: session.user.id } : null;
}
