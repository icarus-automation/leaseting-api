import { Module } from '@nestjs/common';

import { InternalController } from './internal.controller';
import { InternalService } from './internal.service';

// Route protection comes from the global Better Auth AuthGuard + @Roles(['admin']); the service
// provisions directly on PrismaService (identity tables aren't RLS-scoped, so no TenantPrismaService
// needed here).
@Module({
  controllers: [InternalController],
  providers: [InternalService],
})
export class InternalModule {}
