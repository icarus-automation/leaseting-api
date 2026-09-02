import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Organization, Prisma, User } from '@prisma/client';

import { OrganizationMemberRole } from '../../core/auth/organization-roles';
import { createCredentialUser } from '../../core/auth/provisioning';
import { PrismaService } from '../../core/database/prisma.service';
import { DEFAULT_CHARGE_ITEMS } from '../charge-items/charge-item.defaults';
import { DEFAULT_PROPERTY_TYPE_NAMES } from '../property-types/property-type.defaults';
import { seedOrgParkingCatalog } from '../rate-plans/parking-catalog.seed';
import { CreateOrganizationDTO } from './dto/create-organization.dto';
import { CreateOrganizationUserDTO } from './dto/create-organization-user.dto';

export interface ProvisionOrganizationResult {
  organization: Organization;
  admin: User;
}

@Injectable()
export class InternalService {
  constructor(private readonly prisma: PrismaService) {}

  // Onboards a new tenant: creates the organization plus its first owner (Better Auth credential
  // user + an 'owner' membership), atomically. Identity tables only -- no RLS involved yet.
  async createOrganization(body: CreateOrganizationDTO): Promise<ProvisionOrganizationResult> {
    const slug = body.slug ?? this.slugify(body.name);

    try {
      return await this.prisma.$transaction(async (tx) => {
        const slugTaken = await tx.organization.findUnique({ where: { slug } });
        if (slugTaken) throw new ConflictException('Organization slug already in use');

        const organization = await tx.organization.create({ data: { name: body.name, slug } });
        const admin = await createCredentialUser(tx, body.admin);
        await tx.member.create({
          data: { organizationId: organization.id, userId: admin.id, role: 'owner' },
        });

        // Starter lookups. Both tables are FORCE-RLS, so when the app runs as
        // the non-superuser app_user the inserts only pass WITH CHECK if
        // app.current_org_id is set on this transaction's connection.
        await tx.$executeRaw`SELECT set_config('app.current_org_id', ${organization.id}, true)`;
        await tx.propertyType.createMany({
          data: DEFAULT_PROPERTY_TYPE_NAMES.map((name) => ({ organizationId: organization.id, name })),
        });
        await tx.chargeItem.createMany({
          data: DEFAULT_CHARGE_ITEMS.map((item) => ({ organizationId: organization.id, ...item })),
        });
        await seedOrgParkingCatalog(tx, organization.id);

        return { organization, admin };
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('Email or slug already in use');
      }
      throw error;
    }
  }

  async getAllOrganizations(): Promise<Organization[]> {
    return this.prisma.organization.findMany({ orderBy: { createdAt: 'desc' } });
  }

  // Adds an account to an existing organization on request. role maps to the organization member
  // role: ADMIN -> 'admin', MEMBER (default) -> 'member'.
  async createOrganizationUser(organizationId: string, body: CreateOrganizationUserDTO): Promise<User> {
    const organization = await this.prisma.organization.findUnique({ where: { id: organizationId } });
    if (!organization) throw new NotFoundException('Organization not found');

    const role: OrganizationMemberRole = body.role === 'ADMIN' ? 'admin' : 'member';

    try {
      return await this.prisma.$transaction(async (tx) => {
        const user = await createCredentialUser(tx, body);
        await tx.member.create({ data: { organizationId, userId: user.id, role } });
        return user;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('Email already in use');
      }
      throw error;
    }
  }

  private slugify(name: string): string {
    return name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  }
}
