import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { dateOnlyToday } from '../../../common/utils/date.util';
import { PrismaService } from '../../../core/database/prisma.service';
import { runInTenantTransaction } from '../../../core/database/tenant-context';
import { summarizeDeposits, toDay } from '../../deposits/deposits.service';
import { leaseLateFeePolicy, toLateFeeAmount, type LateFeeAmount } from '../../late-fees/late-fee-policy';
import { activeLeaseFilter } from '../../leases/lease-filters.util';
import { toRentCharges } from '../../leases/lease-rent-charges.util';
import { residencePropertyId } from '../../privacy/privacy-consents.service';
import type { PortalAccountContext } from '../portal-session.service';

/** The terms of an active lease. Staff notes on the lease stay out. */
export interface PortalLeaseResponse {
  id: string;
  propertyName: string;
  propertyAddress: string;
  unitNo: string;
  startDate: string;
  endDate: string;
  monthlyRent: string;
  /** What the monthly rent is made of, or empty when it is one amount. */
  rentCharges: { name: string; amount: string }[];
  dueDay: number;
  /** The policy that posts late fees on this lease, or null while automatic late fees are off. */
  lateFees: { graceDays: number; fee: LateFeeAmount } | null;
  deposit: { held: string; pending: string };
}

export interface PortalOfficeContact {
  name: string;
  addressLine: string | null;
  city: string | null;
  phone: string | null;
  email: string | null;
  officeHours: string | null;
}

export interface PortalContactResponse {
  office: PortalOfficeContact;
  /** The property the resident lives in or owns a unit of, or null when they have neither today. */
  property: (PortalOfficeContact & { contactName: string | null }) | null;
}

const PORTAL_LEASE_SELECT = {
  id: true,
  startDate: true,
  endDate: true,
  monthlyRent: true,
  rentCharges: true,
  dueDay: true,
  autoLateFeesEnabled: true,
  lateFeeSource: true,
  lateFeeGraceDays: true,
  lateFeeBasis: true,
  lateFeeFixedAmount: true,
  lateFeePercentRate: true,
  unit: { select: { unitNo: true, property: { select: { name: true, addressLine: true, city: true } } } },
} satisfies Prisma.LeaseSelect;

type PortalLeaseRow = Prisma.LeaseGetPayload<{ select: typeof PORTAL_LEASE_SELECT }>;

const NO_DEPOSIT = { heldBalance: '0.00', pendingAmount: '0.00' };

/** What a resident can read about their own home: the lease they are on, and who to contact. */
@Injectable()
export class PortalResidenceService {
  constructor(private readonly prisma: PrismaService) {}

  /** The resident's active leases, newest first. Empty for an owner, or before move-in. */
  async getLeases(ctx: PortalAccountContext, today = dateOnlyToday()): Promise<PortalLeaseResponse[]> {
    return runInTenantTransaction(this.prisma, ctx.organizationId, async (tx) => {
      const leases = await tx.lease.findMany({
        where: { residentId: ctx.residentId, ...activeLeaseFilter(today) },
        orderBy: { startDate: 'desc' },
        select: PORTAL_LEASE_SELECT,
      });
      const deposits = new Map((await summarizeDeposits(tx, leases)).map((summary) => [summary.leaseId, summary]));
      return leases.map((lease) => toPortalLease(lease, deposits.get(lease.id) ?? NO_DEPOSIT));
    });
  }

  async getContact(ctx: PortalAccountContext): Promise<PortalContactResponse> {
    return runInTenantTransaction(this.prisma, ctx.organizationId, async (tx) => {
      const organization = await tx.organization.findUnique({
        where: { id: ctx.organizationId },
        select: { name: true, addressLine: true, city: true, contactPhone: true, contactEmail: true, officeHours: true },
      });
      if (!organization) throw new NotFoundException('Organization not found');

      const propertyId = await residencePropertyId(tx, ctx.residentId);
      const property = propertyId
        ? await tx.property.findFirst({
            where: { id: propertyId },
            select: {
              name: true,
              addressLine: true,
              city: true,
              contactName: true,
              contactPhone: true,
              contactEmail: true,
              officeHours: true,
            },
          })
        : null;

      return {
        office: toOfficeContact(organization),
        property: property && { ...toOfficeContact(property), contactName: property.contactName },
      };
    });
  }
}

function toPortalLease(
  lease: PortalLeaseRow,
  deposit: { heldBalance: string; pendingAmount: string },
): PortalLeaseResponse {
  const { property } = lease.unit;
  const policy = lease.autoLateFeesEnabled ? leaseLateFeePolicy(lease) : null;
  return {
    id: lease.id,
    propertyName: property.name,
    propertyAddress: `${property.addressLine}, ${property.city}`,
    unitNo: lease.unit.unitNo,
    startDate: toDay(lease.startDate),
    endDate: toDay(lease.endDate),
    monthlyRent: lease.monthlyRent.toFixed(2),
    rentCharges: (toRentCharges(lease.rentCharges) ?? []).map(({ name, amount }) => ({ name, amount: amount.toFixed(2) })),
    dueDay: lease.dueDay,
    lateFees: policy && { graceDays: policy.graceDays, fee: toLateFeeAmount(policy) },
    deposit: { held: deposit.heldBalance, pending: deposit.pendingAmount },
  };
}

function toOfficeContact(row: {
  name: string;
  addressLine: string | null;
  city: string | null;
  contactPhone: string | null;
  contactEmail: string | null;
  officeHours: string | null;
}): PortalOfficeContact {
  return {
    name: row.name,
    addressLine: row.addressLine,
    city: row.city,
    phone: row.contactPhone,
    email: row.contactEmail,
    officeHours: row.officeHours,
  };
}
