import { Injectable, NotFoundException } from '@nestjs/common';

import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import {
  applyOrganizationPatch,
  ORGANIZATION_SELECT,
  type OrganizationPatch,
  type OrganizationRecord,
} from './organization-patch';

@Injectable()
export class OrganizationService {
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  async getOrganization(): Promise<OrganizationRecord> {
    const row = await this.tenantPrisma.client.organization.findUnique({
      where: { id: this.tenantPrisma.organizationId },
      select: ORGANIZATION_SELECT,
    });
    if (!row) throw new NotFoundException('Organization not found');
    return row;
  }

  async updateOrganization(patch: OrganizationPatch): Promise<OrganizationRecord> {
    const current = await this.getOrganization();
    const write = applyOrganizationPatch(current, patch);
    if (write.kind === 'unchanged') return current;
    return this.tenantPrisma.client.organization.update({
      where: { id: this.tenantPrisma.organizationId },
      data: write.data,
      select: ORGANIZATION_SELECT,
    });
  }
}
