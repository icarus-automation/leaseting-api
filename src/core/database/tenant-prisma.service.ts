import { ForbiddenException, Inject, Injectable, Scope } from '@nestjs/common';
import { REQUEST } from '@nestjs/core';
import type { Request } from 'express';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import { PrismaService } from './prisma.service';
import { withTenantContext } from './tenant-context';

type RequestWithSession = Request & { session?: UserSession | null };

/**
 * Request-scoped, RLS-aware Prisma client for tenant-owned tables. Inject
 * this instead of PrismaService in any service that reads/writes data that
 * belongs to an organization (Property, Unit, Lease, etc.) - it fails fast
 * if the request has no active organization instead of silently querying
 * across tenants.
 *
 * The session is read lazily (not in the constructor): Nest instantiates
 * request-scoped providers via `loadPerContext` BEFORE guards execute, so at
 * construction time `request.session` has not been populated by the
 * AuthGuard yet. First access happens inside route handlers, after the guard.
 */
@Injectable({ scope: Scope.REQUEST })
export class TenantPrismaService {
  private _client?: ReturnType<typeof withTenantContext>;
  private _organizationId?: string;

  constructor(
    @Inject(REQUEST) private readonly request: RequestWithSession,
    private readonly prisma: PrismaService,
  ) {}

  // Creates on tenant-owned tables must set organization_id explicitly; RLS
  // WITH CHECK rejects anything that doesn't match app.current_org_id.
  get organizationId(): string {
    if (!this._organizationId) {
      const organizationId = this.request.session?.session.activeOrganizationId;
      if (!organizationId) {
        throw new ForbiddenException('No active organization selected for this request');
      }
      this._organizationId = organizationId;
    }
    return this._organizationId;
  }

  get client(): ReturnType<typeof withTenantContext> {
    this._client ??= withTenantContext(this.prisma, this.organizationId);
    return this._client;
  }
}
