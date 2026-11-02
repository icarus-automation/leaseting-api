import { BadRequestException } from '@nestjs/common';
import { BillStatus, BillType, Prisma } from '@prisma/client';

import { utilityBillingField } from './lease-utility-billing.util';

export function activeLeaseFilter(today: Date): Prisma.LeaseWhereInput {
  return {
    terminatedAt: null,
    startDate: { lte: today },
    endDate: { gte: today },
  };
}

export function overdueBillFilter(today: Date): Prisma.BillWhereInput {
  return {
    status: BillStatus.UNPAID,
    dueDate: { lt: today },
  };
}

/** Leases where Leaseting bills the given utility (`Lease.billsElectricity` / `Lease.billsWater`). */
export function billsUtilityFilter(type: BillType): Pick<Prisma.LeaseWhereInput, 'billsElectricity' | 'billsWater'> {
  const field = utilityBillingField(type);
  if (field === 'billsElectricity') return { billsElectricity: true };
  if (field === 'billsWater') return { billsWater: true };
  throw new BadRequestException('Utility billing applies to electricity and water only');
}
