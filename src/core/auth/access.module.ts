import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';

import { AccessContextService } from './access-context.service';
import { AccessController } from './access.controller';
import { PermissionGuard } from './permission.guard';

/**
 * Registers [PermissionGuard] as a global guard and serves the permission
 * catalog. AppModule must import it right after AudienceModule: Nest runs
 * global guards in registration order, and this guard reads the session the
 * Better Auth guard attaches (see AudienceModule for the ordering rule).
 */
@Module({
  controllers: [AccessController],
  providers: [AccessContextService, { provide: APP_GUARD, useClass: PermissionGuard }],
  exports: [AccessContextService],
})
export class AccessModule {}
