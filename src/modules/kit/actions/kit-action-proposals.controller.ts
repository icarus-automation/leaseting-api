import { Controller, HttpCode, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import type { UserSession } from '@thallesp/nestjs-better-auth';
import type { Request } from 'express';

import { AccessContextService, type RequestWithSession } from '../../../core/auth/access-context.service';
import { RequirePermission } from '../../../core/auth/require-permission.decorator';
import { toAuditActor } from '../../members/member-records';
import { ChangesBriefRecords } from '../../morning-briefs/schedule/changes-brief-records.decorator';
import type { KitActionProposalResponse } from './kit-action-proposal';
import { KitActionProposalsService, type KitProposalActor } from './kit-action-proposals.service';

/**
 * The user's answer to a proposal card under a Kit reply. The guard needs
 * Kit; the service also needs the permission the proposal's action needs,
 * bills:manage for a bill, and that the proposal is in the user's own conversation.
 */
@Controller()
export class KitActionProposalsController {
  constructor(
    private readonly proposals: KitActionProposalsService,
    private readonly accessContext: AccessContextService,
  ) {}

  /** Runs the proposed action as the signed-in user. Confirming again returns the same proposal. */
  @Post('kit/action-proposals/:id/confirm')
  @ChangesBriefRecords()
  @RequirePermission('kit:use')
  @HttpCode(200)
  async confirmActionProposal(
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
    @Req() request: Request,
  ): Promise<KitActionProposalResponse> {
    return this.proposals.confirmActionProposal(id, await this.actorOf(session, request));
  }

  /** Drops a proposal without running it. Cancelling again returns the same proposal. */
  @Post('kit/action-proposals/:id/cancel')
  @RequirePermission('kit:use')
  @HttpCode(200)
  async cancelActionProposal(
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
    @Req() request: Request,
  ): Promise<KitActionProposalResponse> {
    return this.proposals.cancelActionProposal(id, await this.actorOf(session, request));
  }

  private async actorOf(session: UserSession, request: Request): Promise<KitProposalActor> {
    const { permissions } = await this.accessContext.resolve(request as RequestWithSession);
    return { ...toAuditActor(session), permissions };
  }
}
