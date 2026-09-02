import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';

import { AudienceGuard } from './audience.guard';

/**
 * Registers [AudienceGuard] as a global guard.
 *
 * It lives in its own module for one reason: Nest runs global guards in the
 * order their providers are registered, and a module's own providers are
 * registered before the modules it imports. Declaring the guard directly on
 * AppModule therefore runs it *before* the Better Auth guard that attaches
 * `request.session` — with no session to read, the guard silently allows
 * everything. Importing this module after `AuthModule.forRoot` puts it back in
 * the right place.
 */
@Module({
  providers: [
    {
      provide: APP_GUARD,
      useClass: AudienceGuard,
    },
  ],
})
export class AudienceModule {}
