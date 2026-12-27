import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Observable, tap } from 'rxjs';

import type { RequestWithSession } from '../../../core/auth/access-context.service';
import { CHANGES_BRIEF_RECORDS_KEY } from './changes-brief-records.decorator';
import { MorningBriefRefresher } from './morning-brief-refresher.service';

const READ_METHOD = 'GET';

/** Tells the refresher when a route marked with ChangesBriefRecords has written something. */
@Injectable()
export class BriefRecordsInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly refresher: MorningBriefRefresher,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();

    const { method, session } = context.switchToHttp().getRequest<RequestWithSession>();
    const organizationId = session?.session?.activeOrganizationId;
    const changesRecords = this.reflector.getAllAndOverride<boolean | undefined>(CHANGES_BRIEF_RECORDS_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!changesRecords || !organizationId || method === READ_METHOD) return next.handle();

    return next.handle().pipe(tap({ complete: () => this.refresher.recordsChanged(organizationId) }));
  }
}
