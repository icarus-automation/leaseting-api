import { Global, Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';

import { AccessContextService } from './access-context.service';
import { AccessController } from './access.controller';
import { MemberActivityInterceptor } from './member-activity.interceptor';
import { MemberActivityService } from './member-activity.service';
import { PermissionGuard } from './permission.guard';
import { PropertyScopeService } from './property-scope.service';

/**
 * Registers [PermissionGuard] as a global guard, records members' last
 * activity, and serves the permission catalog. AppModule must import it right
 * after AudienceModule: Nest runs global guards in registration order, and
 * this guard reads the session the Better Auth guard attaches (see
 * AudienceModule for the ordering rule).
 *
 * Global so every feature service can inject [PropertyScopeService].
 */
@Global()
@Module({
  controllers: [AccessController],
  providers: [
    AccessContextService,
    PropertyScopeService,
    MemberActivityService,
    { provide: APP_GUARD, useClass: PermissionGuard },
    { provide: APP_INTERCEPTOR, useClass: MemberActivityInterceptor },
  ],
  exports: [AccessContextService, PropertyScopeService, MemberActivityService],
})
export class AccessModule {}
