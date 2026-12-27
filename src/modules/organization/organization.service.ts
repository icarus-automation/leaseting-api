import { Injectable, NotFoundException } from '@nestjs/common';
import { AuditAction, AuditTargetType, Prisma } from '@prisma/client';

import { AuditActor, AuditEventsService } from '../audit-events/audit-events.service';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import {
  applyOrganizationPatch,
  ORGANIZATION_SELECT,
  type OrganizationPatch,
  type OrganizationRecord,
  type OrganizationUpdateData,
} from './organization-patch';

@Injectable()
export class OrganizationService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditEventsService,
  ) {}

  async getOrganization(): Promise<OrganizationRecord> {
    const row = await this.tenantPrisma.client.organization.findUnique({
      where: { id: this.tenantPrisma.organizationId },
      select: ORGANIZATION_SELECT,
    });
    if (!row) throw new NotFoundException('Organization not found');
    return row;
  }

  async updateOrganization(patch: OrganizationPatch, actor: AuditActor | null = null): Promise<OrganizationRecord> {
    const current = await this.getOrganization();
    const write = applyOrganizationPatch(current, patch);
    if (write.kind === 'unchanged') return current;
    return runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      const updated = await tx.organization.update({
        where: { id: this.tenantPrisma.organizationId },
        data: write.data,
        select: ORGANIZATION_SELECT,
      });
      const diff = organizationDiff(current, updated, write.data);
      await this.audit.record(tx, {
        organizationId: this.tenantPrisma.organizationId,
        action: AuditAction.ORGANIZATION_UPDATED,
        actor,
        target: { type: AuditTargetType.ORGANIZATION, id: updated.id, label: updated.name },
        propertyId: null,
        before: diff.before,
        after: diff.after,
      });
      return updated;
    });
  }
}

function organizationDiff(
  current: OrganizationRecord,
  updated: OrganizationRecord,
  data: OrganizationUpdateData,
): { before: Prisma.InputJsonObject; after: Prisma.InputJsonObject } {
  const before: Record<string, string | null> = {};
  const after: Record<string, string | null> = {};
  if (data.name !== undefined) {
    before.name = current.name;
    after.name = updated.name;
  }
  if (data.addressLine !== undefined) {
    before.address = current.addressLine;
    after.address = updated.addressLine;
  }
  if (data.city !== undefined) {
    before.city = current.city;
    after.city = updated.city;
  }
  if (data.contactEmail !== undefined) {
    before.contactEmail = current.contactEmail;
    after.contactEmail = updated.contactEmail;
  }
  if (data.contactPhone !== undefined) {
    before.contactPhone = current.contactPhone;
    after.contactPhone = updated.contactPhone;
  }
  if (data.officeHours !== undefined) {
    before.officeHours = current.officeHours;
    after.officeHours = updated.officeHours;
  }
  if (data.logo !== undefined) {
    before.logo = current.logo ? 'Set' : 'None';
    after.logo = updated.logo ? (current.logo ? 'Replaced' : 'Set') : 'None';
  }
  return { before, after };
}
