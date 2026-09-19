import { BillStatus, Prisma } from '@prisma/client';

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
