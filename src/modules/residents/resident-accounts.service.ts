import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { AuditAction, AuditTargetType, Prisma, ResidentAccountStatus } from '@prisma/client';
import { hashPassword } from 'better-auth/crypto';

import { normalizeEmail } from '../../common/utils/email.util';
import { dateOnlyToday } from '../../common/utils/date.util';
import { generateTemporaryPassword } from '../../common/utils/temporary-password.util';
import { RESIDENT_ROLE } from '../../core/auth/organization-roles';
import { createCredentialUser } from '../../core/auth/provisioning';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { AuditActor, AuditEventsService } from '../audit-events/audit-events.service';
import { activeLeaseFilter } from '../leases/lease-filters.util';
import { DELETED_BY_TENANT, accessWords } from './resident-access-words';

export type PortalAccessState = 'INACTIVE' | 'ACTIVE' | 'DISABLED' | 'MUST_CHANGE_PASSWORD';

export interface PortalAccessResponse {
  residentId: string;
  status: PortalAccessState;
  email: string | null;
  mustChangePassword: boolean;
  /**
   * When the resident deleted their app account. Set only while they have no
   * login (status INACTIVE); activating gives them a new one and clears it.
   */
  appAccountDeletedAt: Date | null;
  temporaryPassword?: string;
}

@Injectable()
export class ResidentAccountsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantPrisma: TenantPrismaService,
    private readonly propertyScope: PropertyScopeService,
    private readonly audit: AuditEventsService,
  ) {}

  async getPortalAccess(residentId: string): Promise<PortalAccessResponse> {
    const resident = await this.requireResident(residentId);
    const account = await this.tenantPrisma.client.residentAccount.findUnique({ where: { residentId } });
    return this.toResponse(resident, account);
  }

  /**
   * A first login, or a new one for a resident who deleted their app account.
   * Either way it starts from a temporary password, and the resident agrees to
   * the privacy notice again from it.
   */
  async activateAccess(residentId: string, email: string, actor: AuditActor | null = null): Promise<PortalAccessResponse> {
    const resident = await this.requireResident(residentId);
    if (resident.isArchived) {
      throw new UnprocessableEntityException('Cannot activate Residence Care for an archived tenant');
    }

    const existing = await this.tenantPrisma.client.residentAccount.findUnique({ where: { residentId } });
    if (existing) {
      throw new ConflictException('Residence Care access is already provisioned for this tenant');
    }

    const normalized = normalizeEmail(email);
    const temporaryPassword = generateTemporaryPassword();
    const propertyId = await this.activeLeasePropertyId(residentId);
    const before = resident.appAccountDeletedAt ? DELETED_BY_TENANT : 'Inactive';

    await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      const user = await createCredentialUser(tx, {
        name: `${resident.firstName} ${resident.lastName}`.trim(),
        email: normalized,
        password: temporaryPassword,
      });

      await tx.member.create({
        data: {
          userId: user.id,
          organizationId: this.tenantPrisma.organizationId,
          role: RESIDENT_ROLE,
        },
      });

      await tx.residentAccount.create({
        data: {
          organizationId: this.tenantPrisma.organizationId,
          residentId,
          userId: user.id,
          status: ResidentAccountStatus.ACTIVE,
          mustChangePassword: true,
        },
      });

      await tx.resident.update({
        where: { id: residentId },
        data: { email: normalized, appAccountDeletedAt: null },
      });
      await this.recordAccess(tx, actor, resident, propertyId, before, 'Must change password');
    });

    return {
      residentId,
      status: 'MUST_CHANGE_PASSWORD',
      email: normalized,
      mustChangePassword: true,
      appAccountDeletedAt: null,
      temporaryPassword,
    };
  }

  async resetAccess(residentId: string, actor: AuditActor | null = null): Promise<PortalAccessResponse> {
    const resident = await this.requireResident(residentId);
    const account = await this.tenantPrisma.client.residentAccount.findUnique({ where: { residentId } });
    if (!account) throw new NotFoundException('Residence Care access has not been activated');

    const temporaryPassword = generateTemporaryPassword();
    const hashed = await hashPassword(temporaryPassword);
    const propertyId = await this.activeLeasePropertyId(residentId);
    const before = accessWords(account.status, account.mustChangePassword);

    await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      await tx.account.updateMany({
        where: { userId: account.userId, providerId: 'credential' },
        data: { password: hashed },
      });
      await tx.residentAccount.update({
        where: { residentId },
        data: { mustChangePassword: true, status: ResidentAccountStatus.ACTIVE, disabledAt: null },
      });
      await tx.session.deleteMany({ where: { userId: account.userId } });
      await this.recordAccess(tx, actor, resident, propertyId, before, 'Must change password');
    });

    return {
      residentId,
      status: 'MUST_CHANGE_PASSWORD',
      email: resident.email,
      mustChangePassword: true,
      appAccountDeletedAt: null,
      temporaryPassword,
    };
  }

  async disableAccess(residentId: string, actor: AuditActor | null = null): Promise<PortalAccessResponse> {
    const resident = await this.requireResident(residentId);
    const account = await this.tenantPrisma.client.residentAccount.findUnique({ where: { residentId } });
    if (!account) throw new NotFoundException('Residence Care access has not been activated');
    const propertyId = await this.activeLeasePropertyId(residentId);
    const before = accessWords(account.status, account.mustChangePassword);

    await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      await tx.residentAccount.update({
        where: { residentId },
        data: { status: ResidentAccountStatus.DISABLED, disabledAt: new Date() },
      });
      await tx.session.deleteMany({ where: { userId: account.userId } });
      await this.recordAccess(tx, actor, resident, propertyId, before, 'Disabled');
    });

    return {
      residentId,
      status: 'DISABLED',
      email: resident.email,
      mustChangePassword: account.mustChangePassword,
      appAccountDeletedAt: null,
    };
  }

  async reactivateAccess(residentId: string, actor: AuditActor | null = null): Promise<PortalAccessResponse> {
    const resident = await this.requireResident(residentId);
    const account = await this.tenantPrisma.client.residentAccount.findUnique({ where: { residentId } });
    if (!account) throw new NotFoundException('Residence Care access has not been activated');
    if (account.status !== ResidentAccountStatus.DISABLED) {
      throw new ConflictException('Residence Care access is not disabled');
    }

    const propertyId = await this.activeLeasePropertyId(residentId);
    const updated = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      const row = await tx.residentAccount.update({
        where: { residentId },
        data: { status: ResidentAccountStatus.ACTIVE, disabledAt: null },
      });
      await this.recordAccess(
        tx,
        actor,
        resident,
        propertyId,
        'Disabled',
        accessWords(row.status, row.mustChangePassword),
      );
      return row;
    });

    return this.toResponse(resident, updated);
  }

  private async activeLeasePropertyId(residentId: string): Promise<string | null> {
    const lease = await this.tenantPrisma.client.lease.findFirst({
      where: { residentId, ...activeLeaseFilter(dateOnlyToday()) },
      select: { unit: { select: { propertyId: true } } },
    });
    return lease?.unit?.propertyId ?? null;
  }

  private async recordAccess(
    tx: Prisma.TransactionClient,
    actor: AuditActor | null,
    resident: { id: string; firstName: string; lastName: string },
    propertyId: string | null,
    before: string,
    after: string,
  ): Promise<void> {
    await this.audit.record(tx, {
      organizationId: this.tenantPrisma.organizationId,
      action: AuditAction.RESIDENT_ACCESS_CHANGED,
      actor,
      target: {
        type: AuditTargetType.RESIDENT,
        id: resident.id,
        label: `${resident.firstName} ${resident.lastName}`.trim(),
      },
      propertyId,
      before: { status: before },
      after: { status: after },
    });
  }

  private async requireResident(residentId: string) {
    const resident = await this.tenantPrisma.client.resident.findFirst({ where: { id: residentId } });
    if (!resident) throw new NotFoundException('Tenant not found');
    await this.propertyScope.assertResident(residentId);
    return resident;
  }

  private toResponse(
    resident: { id: string; email: string | null; appAccountDeletedAt: Date | null },
    account: { status: ResidentAccountStatus; mustChangePassword: boolean } | null,
  ): PortalAccessResponse {
    const base = { residentId: resident.id, email: resident.email };
    if (!account) {
      return { ...base, status: 'INACTIVE', mustChangePassword: false, appAccountDeletedAt: resident.appAccountDeletedAt };
    }
    if (account.status === ResidentAccountStatus.DISABLED) {
      return { ...base, status: 'DISABLED', mustChangePassword: account.mustChangePassword, appAccountDeletedAt: null };
    }
    return {
      ...base,
      status: account.mustChangePassword ? 'MUST_CHANGE_PASSWORD' : 'ACTIVE',
      mustChangePassword: account.mustChangePassword,
      appAccountDeletedAt: null,
    };
  }
}
