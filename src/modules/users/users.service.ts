import { Injectable } from '@nestjs/common';
import { User } from '@prisma/client';

import { PropertyScope } from '../../core/auth/property-scope';
import { PrismaService } from '../../core/database/prisma.service';
import { withTenantContext } from '../../core/database/tenant-context';
import { PropertyAccessResponse, findPropertyRefs, toPropertyAccess } from '../members/property-access';

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  /** People with a membership in `organizationId`, whatever its role or status. Never anyone else. */
  async getAllUsers(organizationId: string): Promise<User[]> {
    return this.prisma.user.findMany({ where: { members: { some: { organizationId } } } });
  }

  async findUserById(id: string, organizationId: string): Promise<User | null> {
    return this.prisma.user.findFirst({ where: { id, members: { some: { organizationId } } } });
  }

  /** The caller's own property limits, with names: they can see every property they are limited to. */
  async getPropertyAccess(organizationId: string | null, scope: PropertyScope): Promise<PropertyAccessResponse> {
    const propertyIds = [...(scope.propertyIds ?? [])].sort();
    if (!organizationId || propertyIds.length === 0) return toPropertyAccess([], new Map());

    const refs = await findPropertyRefs(withTenantContext(this.prisma, organizationId), organizationId, propertyIds, scope);
    return toPropertyAccess(propertyIds, refs);
  }
}
