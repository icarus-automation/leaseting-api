import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditAction, AuditTargetType, Prisma } from '@prisma/client';
import { hashPassword } from 'better-auth/crypto';

import { normalizeEmail } from '../../common/utils/email.util';
import { PARKING_ATTENDANT_ROLE } from '../../core/auth/organization-roles';
import { Permission, grantedPermissionsOf } from '../../core/auth/permissions';
import { PropertyScope } from '../../core/auth/property-scope';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { createCredentialUser } from '../../core/auth/provisioning';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { AuditActor, AuditEventsService } from '../audit-events/audit-events.service';
import { SetPropertyAccessDTO } from '../members/dto/set-property-access.dto';
import { assertCanChangeAttendantPropertyAccess, assertCanGiveProperties } from '../members/member-policy';
import {
  PropertyAccessResponse,
  PropertyRef,
  assertAssignableProperties,
  findPropertyRefs,
  normalizePropertyIds,
  propertyAccessSnapshot,
  samePropertyIds,
  toPropertyAccess,
} from '../members/property-access';
import { CreateParkingAttendantDTO } from './dto/create-parking-attendant.dto';
import { SetParkingAttendantPermissionsDTO } from './dto/set-parking-attendant-permissions.dto';
import { SetParkingAttendantPasswordDTO } from './dto/set-parking-attendant-password.dto';

export type ParkingAttendantStatus = 'ACTIVE' | 'DISABLED';

export interface ParkingAttendantResponse {
  id: string;
  name: string;
  email: string;
  status: ParkingAttendantStatus;
  createdAt: Date;
  /** The properties whose terminals they may work. */
  propertyAccess: PropertyAccessResponse;
  /** Codes given to this login on top of the role, which grants none. */
  grantedPermissions: Permission[];
}

const ATTENDANT_FIELDS = {
  id: true,
  name: true,
  email: true,
  banned: true,
  createdAt: true,
} as const;

const MEMBERSHIP_FIELDS = {
  id: true,
  propertyIds: true,
  grantedPermissions: true,
  user: { select: ATTENDANT_FIELDS },
} satisfies Prisma.MemberSelect;

type AttendantMembership = Prisma.MemberGetPayload<{ select: typeof MEMBERSHIP_FIELDS }>;

export const PARKING_ATTENDANT_DISABLED_REASON = 'Parking terminal access revoked';

const attendantTarget = (membership: AttendantMembership) => ({
  type: AuditTargetType.MEMBER,
  id: membership.id,
  label: `${membership.user.name} <${membership.user.email}>`,
});

/** Parking terminal logins. `:id` on these routes is the attendant's user id. */
@Injectable()
export class ParkingAttendantsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantPrisma: TenantPrismaService,
    private readonly propertyScope: PropertyScopeService,
    private readonly auditEvents: AuditEventsService,
  ) {}

  async getAllParkingAttendants(): Promise<ParkingAttendantResponse[]> {
    const memberships = await this.prisma.member.findMany({
      where: {
        organizationId: this.tenantPrisma.organizationId,
        role: PARKING_ATTENDANT_ROLE,
      },
      select: MEMBERSHIP_FIELDS,
      orderBy: { user: { name: 'asc' } },
    });
    const refs = await this.propertyRefs(memberships.flatMap((membership) => membership.propertyIds));
    return memberships.map((membership) => this.toResponse(membership, refs));
  }

  /** `propertyIds` limits the new login to those properties' terminals; within the creator's own. */
  async createParkingAttendant(actor: AuditActor, body: CreateParkingAttendantDTO): Promise<ParkingAttendantResponse> {
    const organizationId = this.tenantPrisma.organizationId;
    const propertyIds = normalizePropertyIds(body.propertyIds ?? []);
    assertCanGiveProperties(await this.propertyScope.resolve(), propertyIds);

    const { created, refs } = await runInTenantTransaction(this.prisma, organizationId, async (tx) => {
      await assertAssignableProperties(tx, organizationId, propertyIds);
      const user = await createCredentialUser(tx, {
        name: body.name.trim(),
        email: normalizeEmail(body.email),
        password: body.password,
      });

      const membership = await tx.member.create({
        data: { organizationId, userId: user.id, role: PARKING_ATTENDANT_ROLE, propertyIds },
        select: MEMBERSHIP_FIELDS,
      });

      const propertyRefs = await findPropertyRefs(tx, organizationId, propertyIds, PropertyScope.ALL);
      if (propertyIds.length > 0) {
        await this.auditEvents.record(tx, {
          organizationId,
          action: AuditAction.MEMBER_PROPERTY_ACCESS_CHANGED,
          actor,
          target: attendantTarget(membership),
          before: propertyAccessSnapshot([], propertyRefs),
          after: propertyAccessSnapshot(propertyIds, propertyRefs),
        });
      }
      return { created: membership, refs: propertyRefs };
    });

    return this.toResponse(created, refs);
  }

  async getAttendantPropertyAccess(id: string): Promise<PropertyAccessResponse> {
    const membership = await this.requireAttendantMembership(this.prisma, id);
    return toPropertyAccess(membership.propertyIds, await this.propertyRefs(membership.propertyIds));
  }

  /** Replaces the attendant's property limits. `[]` gives every property. A no-op writes nothing. */
  async setAttendantPropertyAccess(
    actor: AuditActor,
    id: string,
    body: SetPropertyAccessDTO,
  ): Promise<ParkingAttendantResponse> {
    const organizationId = this.tenantPrisma.organizationId;
    const requested = normalizePropertyIds(body.propertyIds);
    const actorScope = await this.propertyScope.resolve();

    return runInTenantTransaction(this.prisma, organizationId, async (tx) => {
      const membership = await this.lockAttendantMembership(tx, id);
      const current = normalizePropertyIds(membership.propertyIds);
      assertCanChangeAttendantPropertyAccess(actorScope, { propertyIds: current }, requested);
      await assertAssignableProperties(tx, organizationId, requested);

      const refs = await findPropertyRefs(tx, organizationId, [...current, ...requested], PropertyScope.ALL);
      if (samePropertyIds(current, requested)) return this.toResponse(membership, refs);

      await tx.member.update({ where: { id: membership.id }, data: { propertyIds: requested } });
      await this.auditEvents.record(tx, {
        organizationId,
        action: AuditAction.MEMBER_PROPERTY_ACCESS_CHANGED,
        actor,
        target: attendantTarget(membership),
        before: propertyAccessSnapshot(current, refs),
        after: propertyAccessSnapshot(requested, refs),
      });
      return this.toResponse({ ...membership, propertyIds: requested }, refs);
    });
  }

  /** Replaces the codes given to this login. `[]` takes them back. A no-op writes nothing. */
  async setAttendantPermissions(
    actor: AuditActor,
    id: string,
    body: SetParkingAttendantPermissionsDTO,
  ): Promise<ParkingAttendantResponse> {
    const organizationId = this.tenantPrisma.organizationId;
    const requested = grantedPermissionsOf(PARKING_ATTENDANT_ROLE, body.permissions);
    const actorScope = await this.propertyScope.resolve();

    const updated = await runInTenantTransaction(this.prisma, organizationId, async (tx) => {
      const membership = await this.lockAttendantMembership(tx, id);
      // The code works at every property the attendant works, so the actor must cover them all.
      assertCanChangeAttendantPropertyAccess(actorScope, membership, membership.propertyIds);

      const current = grantedPermissionsOf(PARKING_ATTENDANT_ROLE, membership.grantedPermissions);
      if (current.join() === requested.join()) return membership;

      await tx.member.update({ where: { id: membership.id }, data: { grantedPermissions: requested } });
      await this.auditEvents.record(tx, {
        organizationId,
        action: AuditAction.MEMBER_PERMISSIONS_CHANGED,
        actor,
        target: attendantTarget(membership),
        before: { permissions: current },
        after: { permissions: requested },
      });
      return { ...membership, grantedPermissions: requested };
    });

    return this.toResponse(updated, await this.propertyRefs(updated.propertyIds));
  }

  async setPassword(
    id: string,
    body: SetParkingAttendantPasswordDTO,
  ): Promise<ParkingAttendantResponse> {
    const membership = await this.requireAttendantMembership(this.prisma, id);
    const hashed = await hashPassword(body.password);

    await this.prisma.$transaction([
      this.prisma.account.updateMany({
        where: { userId: id, providerId: 'credential' },
        data: { password: hashed },
      }),
      this.prisma.session.deleteMany({ where: { userId: id } }),
    ]);

    return this.toResponse(membership, await this.propertyRefs(membership.propertyIds));
  }

  async disableParkingAttendant(id: string): Promise<ParkingAttendantResponse> {
    const membership = await this.requireAttendantMembership(this.prisma, id);
    if (membership.user.banned) throw new ConflictException('This attendant is already disabled');

    const [user] = await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id },
        data: { banned: true, banReason: PARKING_ATTENDANT_DISABLED_REASON },
        select: ATTENDANT_FIELDS,
      }),
      this.prisma.session.deleteMany({ where: { userId: id } }),
    ]);

    return this.toResponse({ ...membership, user }, await this.propertyRefs(membership.propertyIds));
  }

  async enableParkingAttendant(id: string): Promise<ParkingAttendantResponse> {
    const membership = await this.requireAttendantMembership(this.prisma, id);
    if (!membership.user.banned) throw new ConflictException('This attendant is not disabled');

    const user = await this.prisma.user.update({
      where: { id },
      data: { banned: false, banReason: null, banExpires: null },
      select: ATTENDANT_FIELDS,
    });

    return this.toResponse({ ...membership, user }, await this.propertyRefs(membership.propertyIds));
  }

  /** Locks the membership row until commit, so two changes to one attendant run one after the other. */
  private async lockAttendantMembership(tx: Prisma.TransactionClient, userId: string): Promise<AttendantMembership> {
    await tx.$queryRaw`
      SELECT "id" FROM "members"
      WHERE "user_id" = ${userId} AND "organization_id" = ${this.tenantPrisma.organizationId} AND "role" = ${PARKING_ATTENDANT_ROLE}
      FOR UPDATE
    `;
    return this.requireAttendantMembership(tx, userId);
  }

  private async requireAttendantMembership(
    db: Pick<Prisma.TransactionClient, 'member'>,
    userId: string,
  ): Promise<AttendantMembership> {
    const membership = await db.member.findFirst({
      where: {
        userId,
        organizationId: this.tenantPrisma.organizationId,
        role: PARKING_ATTENDANT_ROLE,
      },
      select: MEMBERSHIP_FIELDS,
    });
    if (!membership) throw new NotFoundException('Parking attendant not found');
    return membership;
  }

  /** Property names the caller may see, for these limits. */
  private async propertyRefs(propertyIds: readonly string[]): Promise<Map<string, PropertyRef>> {
    return findPropertyRefs(
      this.tenantPrisma.client,
      this.tenantPrisma.organizationId,
      propertyIds,
      await this.propertyScope.resolve(),
    );
  }

  private toResponse(
    { user, propertyIds, grantedPermissions }: AttendantMembership,
    refs: ReadonlyMap<string, PropertyRef>,
  ): ParkingAttendantResponse {
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      status: user.banned ? 'DISABLED' : 'ACTIVE',
      createdAt: user.createdAt,
      propertyAccess: toPropertyAccess(normalizePropertyIds(propertyIds), refs),
      grantedPermissions: grantedPermissionsOf(PARKING_ATTENDANT_ROLE, grantedPermissions),
    };
  }
}
