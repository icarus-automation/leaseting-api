import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { AuditAction, AuditTargetType, Prisma, ResidentAccountStatus } from '@prisma/client';

import { normalizeEmail } from '../../common/utils/email.util';
import { dateOnlyToday } from '../../common/utils/date.util';
import { OrganizationAuthService } from '../../core/auth/organization-auth.service';
import { RESIDENT_ROLE } from '../../core/auth/organization-roles';
import { createCredentialUser } from '../../core/auth/provisioning';
import { requestPasswordReset } from '../../core/auth/request-password-reset';
import { sendTenantInvite } from '../../core/auth/set-password-link';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { AuditActor, AuditEventsService } from '../audit-events/audit-events.service';
import { activeLeaseFilter } from '../leases/lease-filters.util';
import { accessStatusOf, findActorMember, findMember } from '../members/member-records';
import { assertCanResetPassword } from '../members/member-policy';
import { DELETED_BY_TENANT, accessWords } from './resident-access-words';

export type PortalAccessState = 'INACTIVE' | 'ACTIVE' | 'DISABLED' | 'INVITED';

export interface PortalAccessResponse {
  residentId: string;
  status: PortalAccessState;
  email: string | null;
  /**
   * When the resident deleted their app account. Set only while they have no
   * login (status INACTIVE); activating gives them a new one and clears it.
   */
  appAccountDeletedAt: Date | null;
}

@Injectable()
export class ResidentAccountsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantPrisma: TenantPrismaService,
    private readonly propertyScope: PropertyScopeService,
    private readonly audit: AuditEventsService,
    private readonly organizationAuth: OrganizationAuthService,
  ) {}

  async getPortalAccess(residentId: string): Promise<PortalAccessResponse> {
    const resident = await this.requireResident(residentId);
    const account = await this.loadAccount(residentId);
    return this.toResponse(resident, account);
  }

  /**
   * A first login, or a new one for a resident who deleted their app account.
   * The email carries a link where they choose their password.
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
    const propertyId = await this.activeLeasePropertyId(residentId);
    const place = await this.residentPlace(residentId);
    const before = resident.appAccountDeletedAt ? DELETED_BY_TENANT : 'Inactive';
    const tenantName = `${resident.firstName} ${resident.lastName}`.trim();

    await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      const user = await createCredentialUser(tx, { name: tenantName, email: normalized });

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
        },
      });

      await tx.resident.update({
        where: { id: residentId },
        data: { email: normalized, appAccountDeletedAt: null },
      });
      await sendTenantInvite(tx, {
        organizationId: this.tenantPrisma.organizationId,
        userId: user.id,
        email: normalized,
        tenantName,
        propertyName: place?.propertyName ?? null,
        unitNo: place?.unitNo ?? null,
      });
      await this.recordAccess(tx, actor, resident, propertyId, before, 'Invited');
    });

    return {
      residentId,
      status: 'INVITED',
      email: normalized,
      appAccountDeletedAt: null,
    };
  }

  async resetAccess(residentId: string, actor: AuditActor | null = null): Promise<PortalAccessResponse> {
    const resident = await this.requireResident(residentId);
    const account = await this.loadAccount(residentId);
    if (!account) throw new NotFoundException('Residence Care access has not been activated');
    if (!actor) throw new ForbiddenException('Insufficient permissions');

    const propertyId = await this.activeLeasePropertyId(residentId);
    const before = accessWords(account.status, passwordMissing(account));

    await this.organizationAuth.runInTransaction(this.tenantPrisma.organizationId, async (tx) => {
      const actorMember = await findActorMember(tx, this.tenantPrisma.organizationId, actor.id);
      const target = await tx.member.findFirst({
        where: { organizationId: this.tenantPrisma.organizationId, userId: account.userId },
        select: { id: true },
      });
      if (!target) throw new NotFoundException('Member not found');
      const member = await findMember(tx, this.tenantPrisma.organizationId, target.id);
      assertCanResetPassword(actorMember, member, accessStatusOf(member));
      await requestPasswordReset(resident.email ?? member.user.email);
      await this.recordAccess(tx, actor, resident, propertyId, before, 'Password reset sent');
    });

    return this.toResponse(resident, account);
  }

  async disableAccess(residentId: string, actor: AuditActor | null = null): Promise<PortalAccessResponse> {
    const resident = await this.requireResident(residentId);
    const account = await this.loadAccount(residentId);
    if (!account) throw new NotFoundException('Residence Care access has not been activated');
    const propertyId = await this.activeLeasePropertyId(residentId);
    const before = accessWords(account.status, passwordMissing(account));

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
      appAccountDeletedAt: null,
    };
  }

  async reactivateAccess(residentId: string, actor: AuditActor | null = null): Promise<PortalAccessResponse> {
    const resident = await this.requireResident(residentId);
    const account = await this.loadAccount(residentId);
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
        accessWords(row.status, passwordMissing(account)),
      );
      return row;
    });

    return this.toResponse(resident, { ...account, status: updated.status });
  }

  private loadAccount(residentId: string) {
    return this.tenantPrisma.client.residentAccount.findUnique({
      where: { residentId },
      include: {
        user: {
          select: {
            accounts: { where: { providerId: 'credential' }, select: { password: true }, take: 1 },
          },
        },
      },
    });
  }

  private async residentPlace(residentId: string): Promise<{ propertyName: string; unitNo: string } | null> {
    const today = dateOnlyToday();
    const lease = await this.tenantPrisma.client.lease.findFirst({
      where: { residentId, ...activeLeaseFilter(today) },
      orderBy: { startDate: 'desc' },
      select: { unit: { select: { unitNo: true, property: { select: { name: true } } } } },
    });
    if (lease) return { propertyName: lease.unit.property.name, unitNo: lease.unit.unitNo };
    const ownership = await this.tenantPrisma.client.unitOwnership.findFirst({
      where: { residentId, startDate: { lte: today }, endDate: null },
      orderBy: { startDate: 'desc' },
      select: { unit: { select: { unitNo: true, property: { select: { name: true } } } } },
    });
    if (!ownership) return null;
    return { propertyName: ownership.unit.property.name, unitNo: ownership.unit.unitNo };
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
    account: { status: ResidentAccountStatus; user?: { accounts: { password: string | null }[] } } | null,
  ): PortalAccessResponse {
    const base = { residentId: resident.id, email: resident.email };
    if (!account) {
      return { ...base, status: 'INACTIVE', appAccountDeletedAt: resident.appAccountDeletedAt };
    }
    if (account.status === ResidentAccountStatus.DISABLED) {
      return { ...base, status: 'DISABLED', appAccountDeletedAt: null };
    }
    return {
      ...base,
      status: passwordMissing(account) ? 'INVITED' : 'ACTIVE',
      appAccountDeletedAt: null,
    };
  }
}

function passwordMissing(account: { user?: { accounts: { password: string | null }[] } }): boolean {
  const credential = account.user?.accounts[0];
  return credential !== undefined && credential.password === null;
}
