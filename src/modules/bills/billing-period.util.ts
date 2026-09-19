export function periodStart(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

export function candidatePeriods(today: Date): [Date, Date, Date] {
  const year = today.getUTCFullYear();
  const month = today.getUTCMonth();
  return [
    new Date(Date.UTC(year, month - 1, 1)),
    new Date(Date.UTC(year, month, 1)),
    new Date(Date.UTC(year, month + 1, 1)),
  ];
}

export function rentDueDate(period: Date, dueDay: number): Date {
  const year = period.getUTCFullYear();
  const month = period.getUTCMonth();
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(dueDay, lastDay)));
}

export function addDaysUtc(date: Date, days: number): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + days));
}

export function diffDaysUtc(from: Date, to: Date): number {
  return Math.round((to.getTime() - from.getTime()) / (24 * 60 * 60 * 1000));
}

export function monthKey(leaseId: string, date: Date): string {
  return `${leaseId}:${date.getUTCFullYear()}-${date.getUTCMonth()}`;
}
