import { Module } from '@nestjs/common';

import { INVITATION_EMAIL_SENDER, sendInvitationEmail } from '../../core/auth/invitation-email.hook';
import { OrganizationAuthService } from '../../core/auth/organization-auth.service';
import { AuditEventsModule } from '../audit-events/audit-events.module';
import { InvitationsController } from './invitations.controller';
import { InvitationsService } from './invitations.service';
import { MembersController } from './members.controller';
import { MembersService } from './members.service';

@Module({
  imports: [AuditEventsModule],
  controllers: [MembersController, InvitationsController],
  providers: [
    MembersService,
    InvitationsService,
    OrganizationAuthService,
    { provide: INVITATION_EMAIL_SENDER, useValue: sendInvitationEmail },
  ],
})
export class MembersModule {}
