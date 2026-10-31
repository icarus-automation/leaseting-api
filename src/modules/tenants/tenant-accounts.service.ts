import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { TenantAccountStatus } from '@prisma/client';
import { hashPassword } from 'better-auth/crypto';

import { normalizeEmail } from '../../common/utils/email.util';
import { generateTemporaryPassword } from '../../common/utils/temporary-password.util';
import { TENANT_ROLE } from '../../core/auth/organization-roles';
import { createCredentialUser } from '../../core/auth/provisioning';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';

export type PortalAccessState = 'INACTIVE' | 'ACTIVE' | 'DISABLED' | 'MUST_CHANGE_PASSWORD';

export interface PortalAccessResponse {
  tenantId: string;
  status: PortalAccessState;
  email: string | null;
  mustChangePassword: boolean;
  temporaryPassword?: string;
}

@Injectable()
export class TenantAccountsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantPrisma: TenantPrismaService,
    private readonly propertyScope: PropertyScopeService,
  ) {}

  async getPortalAccess(tenantId: string): Promise<PortalAccessResponse> {
    const tenant = await this.requireTenant(tenantId);
    const account = await this.tenantPrisma.client.tenantAccount.findUnique({ where: { tenantId } });
    return this.toResponse(tenant.id, tenant.email, account);
  }

  async activateAccess(tenantId: string, email: string): Promise<PortalAccessResponse> {
    const tenant = await this.requireTenant(tenantId);
    if (tenant.isArchived) {
      throw new UnprocessableEntityException('Cannot activate Residence Care for an archived tenant');
    }

    const existing = await this.tenantPrisma.client.tenantAccount.findUnique({ where: { tenantId } });
    if (existing) {
      throw new ConflictException('Residence Care access is already provisioned for this tenant');
    }

    const normalized = normalizeEmail(email);
    const temporaryPassword = generateTemporaryPassword();

    await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      const user = await createCredentialUser(tx, {
        name: `${tenant.firstName} ${tenant.lastName}`.trim(),
        email: normalized,
        password: temporaryPassword,
      });

      await tx.member.create({
        data: {
          userId: user.id,
          organizationId: this.tenantPrisma.organizationId,
          role: TENANT_ROLE,
        },
      });

      await tx.tenantAccount.create({
        data: {
          organizationId: this.tenantPrisma.organizationId,
          tenantId,
          userId: user.id,
          status: TenantAccountStatus.ACTIVE,
          mustChangePassword: true,
        },
      });

      await tx.tenant.update({
        where: { id: tenantId },
        data: { email: normalized },
      });
    });

    return {
      tenantId,
      status: 'MUST_CHANGE_PASSWORD',
      email: normalized,
      mustChangePassword: true,
      temporaryPassword,
    };
  }

  async resetAccess(tenantId: string): Promise<PortalAccessResponse> {
    const tenant = await this.requireTenant(tenantId);
    const account = await this.tenantPrisma.client.tenantAccount.findUnique({ where: { tenantId } });
    if (!account) throw new NotFoundException('Residence Care access has not been activated');

    const temporaryPassword = generateTemporaryPassword();
    const hashed = await hashPassword(temporaryPassword);

    await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      await tx.account.updateMany({
        where: { userId: account.userId, providerId: 'credential' },
        data: { password: hashed },
      });
      await tx.tenantAccount.update({
        where: { tenantId },
        data: { mustChangePassword: true, status: TenantAccountStatus.ACTIVE, disabledAt: null },
      });
      await tx.session.deleteMany({ where: { userId: account.userId } });
    });

    return {
      tenantId,
      status: 'MUST_CHANGE_PASSWORD',
      email: tenant.email,
      mustChangePassword: true,
      temporaryPassword,
    };
  }

  async disableAccess(tenantId: string): Promise<PortalAccessResponse> {
    const tenant = await this.requireTenant(tenantId);
    const account = await this.tenantPrisma.client.tenantAccount.findUnique({ where: { tenantId } });
    if (!account) throw new NotFoundException('Residence Care access has not been activated');

    await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      await tx.tenantAccount.update({
        where: { tenantId },
        data: { status: TenantAccountStatus.DISABLED, disabledAt: new Date() },
      });
      await tx.session.deleteMany({ where: { userId: account.userId } });
    });

    return {
      tenantId,
      status: 'DISABLED',
      email: tenant.email,
      mustChangePassword: account.mustChangePassword,
    };
  }

  async reactivateAccess(tenantId: string): Promise<PortalAccessResponse> {
    const tenant = await this.requireTenant(tenantId);
    const account = await this.tenantPrisma.client.tenantAccount.findUnique({ where: { tenantId } });
    if (!account) throw new NotFoundException('Residence Care access has not been activated');
    if (account.status !== TenantAccountStatus.DISABLED) {
      throw new ConflictException('Residence Care access is not disabled');
    }

    const updated = await this.tenantPrisma.client.tenantAccount.update({
      where: { tenantId },
      data: { status: TenantAccountStatus.ACTIVE, disabledAt: null },
    });

    return this.toResponse(tenant.id, tenant.email, updated);
  }

  private async requireTenant(tenantId: string) {
    const tenant = await this.tenantPrisma.client.tenant.findFirst({ where: { id: tenantId } });
    if (!tenant) throw new NotFoundException('Tenant not found');
    await this.propertyScope.assertTenant(tenantId);
    return tenant;
  }

  private toResponse(
    tenantId: string,
    email: string | null,
    account: { status: TenantAccountStatus; mustChangePassword: boolean } | null,
  ): PortalAccessResponse {
    if (!account) {
      return { tenantId, status: 'INACTIVE', email, mustChangePassword: false };
    }
    if (account.status === TenantAccountStatus.DISABLED) {
      return { tenantId, status: 'DISABLED', email, mustChangePassword: account.mustChangePassword };
    }
    return {
      tenantId,
      status: account.mustChangePassword ? 'MUST_CHANGE_PASSWORD' : 'ACTIVE',
      email,
      mustChangePassword: account.mustChangePassword,
    };
  }
}
