import { BillStatus, Prisma } from '@prisma/client';

// Lease currently in force: not terminated early and today within its dates.
export function activeLeaseFilter(today: Date): Prisma.LeaseWhereInput {
  return {
    terminatedAt: null,
    startDate: { lte: today },
    endDate: { gte: today },
  };
}

// A bill is overdue only once its due date has passed; due today is not overdue yet.
export function overdueBillFilter(today: Date): Prisma.BillWhereInput {
  return {
    status: BillStatus.UNPAID,
    dueDate: { lt: today },
  };
}
