export class TransferBeforeStartError extends Error {
  constructor() {
    super('Transfer date is before the ownership started');
  }
}

export interface ResalePlan {
  close: { id: string; endDate: Date };
  open: { residentId: string; startDate: Date };
}

export function sameUtcDate(left: Date, right: Date): boolean {
  return left.toISOString().slice(0, 10) === right.toISOString().slice(0, 10);
}

export function planResale(
  current: { id: string; startDate: Date },
  transferDate: Date,
  nextResidentId: string,
): ResalePlan {
  if (transferDate.getTime() < current.startDate.getTime()) {
    throw new TransferBeforeStartError();
  }
  return {
    close: { id: current.id, endDate: transferDate },
    open: { residentId: nextResidentId, startDate: transferDate },
  };
}

export function matchingResale(
  open: { residentId: string; startDate: Date },
  closed: { id: string; endDate: Date } | null,
  request: { residentId: string; transferDate: Date },
): { closedId: string } | null {
  if (!closed) return null;
  if (open.residentId !== request.residentId) return null;
  if (!sameUtcDate(open.startDate, request.transferDate)) return null;
  if (!sameUtcDate(closed.endDate, request.transferDate)) return null;
  return { closedId: closed.id };
}
