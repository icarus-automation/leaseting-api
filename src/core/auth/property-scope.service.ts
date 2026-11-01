import { Inject, Injectable, Scope } from '@nestjs/common';
import { REQUEST } from '@nestjs/core';

import { TenantPrismaService } from '../database/tenant-prisma.service';
import { AccessContextService } from './access-context.service';
import type { RequestWithSession } from './access-context.service';
import { PropertyScope, propertyAccessDenied } from './property-scope';

/**
 * The caller's property limits, for services that read or change
 * property-bound records. Resolved once per request with the rest of the
 * access context. Background work has no request: it takes a
 * {@link PropertyScope} value instead.
 */
@Injectable({ scope: Scope.REQUEST })
export class PropertyScopeService {
  constructor(
    @Inject(REQUEST) private readonly request: RequestWithSession,
    private readonly accessContext: AccessContextService,
    private readonly tenantPrisma: TenantPrismaService,
  ) {}

  async resolve(): Promise<PropertyScope> {
    return (await this.accessContext.resolve(this.request)).propertyScope;
  }

  /** 403 unless the caller may work with `propertyId`. */
  async assertProperty(propertyId: string | null | undefined): Promise<PropertyScope> {
    const scope = await this.resolve();
    scope.assertIncludes(propertyId);
    return scope;
  }

  /** 403 for a limited caller, for changes that reach every property. */
  async assertAllProperties(): Promise<PropertyScope> {
    const scope = await this.resolve();
    scope.assertUnlimited();
    return scope;
  }

  /**
   * 403 for a parking filter that names a property, or a terminal at one,
   * outside the caller's limits. An unknown terminal just matches nothing.
   */
  async assertParkingFilter(filter: { propertyId?: string; terminalId?: string }): Promise<PropertyScope> {
    const scope = await this.resolve();
    if (!scope.isLimited) return scope;

    if (filter.propertyId) scope.assertIncludes(filter.propertyId);
    if (filter.terminalId) {
      const terminal = await this.tenantPrisma.client.parkingTerminal.findFirst({
        where: { id: filter.terminalId },
        select: { propertyId: true },
      });
      if (terminal) scope.assertIncludes(terminal.propertyId);
    }
    return scope;
  }

  /**
   * 403 unless the resident is within the caller's properties (see
   * {@link PropertyScope.residentWhere}). Call it after the resident was found,
   * so a missing resident still answers 404.
   */
  async assertResident(residentId: string): Promise<PropertyScope> {
    const scope = await this.resolve();
    if (!scope.isLimited) return scope;

    const visible = await this.tenantPrisma.client.resident.count({ where: scope.residentWhere({ id: residentId }) });
    if (visible === 0) throw propertyAccessDenied();
    return scope;
  }
}
