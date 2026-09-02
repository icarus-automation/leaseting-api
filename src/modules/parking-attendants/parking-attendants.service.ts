import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { hashPassword } from 'better-auth/crypto';

import { normalizeEmail } from '../../common/utils/email.util';
import { PARKING_ATTENDANT_ROLE } from '../../core/auth/organization-roles';
import { createCredentialUser } from '../../core/auth/provisioning';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { CreateParkingAttendantDTO } from './dto/create-parking-attendant.dto';
import { SetParkingAttendantPasswordDTO } from './dto/set-parking-attendant-password.dto';

export type ParkingAttendantStatus = 'ACTIVE' | 'DISABLED';

export interface ParkingAttendantResponse {
  id: string;
  name: string;
  email: string;
  status: ParkingAttendantStatus;
  createdAt: Date;
}

const ATTENDANT_FIELDS = {
  id: true,
  name: true,
  email: true,
  banned: true,
  createdAt: true,
} as const;

type AttendantUser = {
  id: string;
  name: string;
  email: string;
  banned: boolean | null;
  createdAt: Date;
};

/** Recorded on the user so a support query can tell this apart from a platform ban. */
export const PARKING_ATTENDANT_DISABLED_REASON = 'Parking terminal access revoked';

/**
 * Terminal logins, managed from Settings.
 *
 * An attendant is a `user` plus a `members` row carrying the
 * `parking_attendant` role — no table of its own, because the membership is
 * the whole record. Disabling sets Better Auth's `banned` flag, which its
 * admin plugin already enforces at sign-in, rather than deleting an account
 * that parking transactions will reference.
 *
 * `users` and `members` are Better Auth tables and sit outside RLS, so every
 * query here scopes by the session's organization explicitly.
 */
@Injectable()
export class ParkingAttendantsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantPrisma: TenantPrismaService,
  ) {}

  async getAllParkingAttendants(): Promise<ParkingAttendantResponse[]> {
    const memberships = await this.prisma.member.findMany({
      where: {
        organizationId: this.tenantPrisma.organizationId,
        role: PARKING_ATTENDANT_ROLE,
      },
      select: { user: { select: ATTENDANT_FIELDS } },
      orderBy: { user: { name: 'asc' } },
    });
    return memberships.map(({ user }) => this.toResponse(user));
  }

  async createParkingAttendant(body: CreateParkingAttendantDTO): Promise<ParkingAttendantResponse> {
    const organizationId = this.tenantPrisma.organizationId;

    const user = await runInTenantTransaction(this.prisma, organizationId, async (tx) => {
      const created = await createCredentialUser(tx, {
        name: body.name.trim(),
        email: normalizeEmail(body.email),
        password: body.password,
      });

      await tx.member.create({
        data: { organizationId, userId: created.id, role: PARKING_ATTENDANT_ROLE },
      });

      return created;
    });

    return this.toResponse(user);
  }

  async setPassword(
    id: string,
    body: SetParkingAttendantPasswordDTO,
  ): Promise<ParkingAttendantResponse> {
    const attendant = await this.requireAttendant(id);
    const hashed = await hashPassword(body.password);

    await this.prisma.$transaction([
      this.prisma.account.updateMany({
        where: { userId: id, providerId: 'credential' },
        data: { password: hashed },
      }),
      // Any handheld still holding the old credential is signed out.
      this.prisma.session.deleteMany({ where: { userId: id } }),
    ]);

    return this.toResponse(attendant);
  }

  async disableParkingAttendant(id: string): Promise<ParkingAttendantResponse> {
    const attendant = await this.requireAttendant(id);
    if (attendant.banned) throw new ConflictException('This attendant is already disabled');

    const [user] = await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id },
        data: { banned: true, banReason: PARKING_ATTENDANT_DISABLED_REASON },
        select: ATTENDANT_FIELDS,
      }),
      this.prisma.session.deleteMany({ where: { userId: id } }),
    ]);

    return this.toResponse(user);
  }

  async enableParkingAttendant(id: string): Promise<ParkingAttendantResponse> {
    const attendant = await this.requireAttendant(id);
    if (!attendant.banned) throw new ConflictException('This attendant is not disabled');

    const user = await this.prisma.user.update({
      where: { id },
      data: { banned: false, banReason: null, banExpires: null },
      select: ATTENDANT_FIELDS,
    });

    return this.toResponse(user);
  }

  // Scoped by organization as well as by role: an admin of one organization
  // must not be able to reach an attendant of another by guessing an id.
  private async requireAttendant(userId: string): Promise<AttendantUser> {
    const membership = await this.prisma.member.findFirst({
      where: {
        userId,
        organizationId: this.tenantPrisma.organizationId,
        role: PARKING_ATTENDANT_ROLE,
      },
      select: { user: { select: ATTENDANT_FIELDS } },
    });
    if (!membership) throw new NotFoundException('Parking attendant not found');
    return membership.user;
  }

  private toResponse(user: AttendantUser): ParkingAttendantResponse {
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      status: user.banned ? 'DISABLED' : 'ACTIVE',
      createdAt: user.createdAt,
    };
  }
}
