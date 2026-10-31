import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import type { Observable } from 'rxjs';

import type { RequestWithSession } from './access-context.service';
import { MemberActivityService } from './member-activity.service';

/**
 * Records "last active" for every signed-in request the guards let through,
 * in the session's active organization. The write runs beside the request:
 * a failure is logged, never surfaced.
 */
@Injectable()
export class MemberActivityInterceptor implements NestInterceptor {
  private readonly logger = new Logger(MemberActivityInterceptor.name);

  constructor(private readonly activity: MemberActivityService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() === 'http') {
      const session = context.switchToHttp().getRequest<RequestWithSession>().session;
      const userId = session?.user?.id;
      const organizationId = session?.session?.activeOrganizationId;
      if (userId && organizationId) {
        this.activity.recordActivity(userId, organizationId).catch((error: unknown) => {
          this.logger.warn(
            `Could not record activity for user ${userId}: ${error instanceof Error ? error.message : String(error)}`,
          );
        });
      }
    }
    return next.handle();
  }
}
