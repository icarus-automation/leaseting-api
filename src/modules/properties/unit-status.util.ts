import { PropertyMode } from '@prisma/client';

export type UnitOccupancyStatus = 'OCCUPIED' | 'VACANT';

export type UnitWireStatus = UnitOccupancyStatus | 'SOLD' | 'AVAILABLE';

export interface UnitDisplayState {
  status: UnitWireStatus;
  hasOverdueBills: boolean;
}

export interface UnitSummary {
  total: number;
  settled: number;
  overdue: number;
  vacant: number;
}

export function deriveUnitState(activeLeases: { bills: { id: string }[] }[]): UnitDisplayState {
  const activeLease = activeLeases[0];
  if (!activeLease) return { status: 'VACANT', hasOverdueBills: false };
  return { status: 'OCCUPIED', hasOverdueBills: activeLease.bills.length > 0 };
}

/** Condo reads the open ownership. Rental reads the active lease. Callers pass both and do not branch. */
export function resolveUnitDisplay(
  mode: PropertyMode,
  activeLeases: { bills: { id: string }[] }[],
  openOwnership: { id?: string; bills?: { id: string }[] } | null,
): UnitDisplayState {
  if (mode === PropertyMode.CONDO) {
    return {
      status: openOwnership ? 'SOLD' : 'AVAILABLE',
      hasOverdueBills: Boolean(openOwnership?.bills?.length),
    };
  }
  return deriveUnitState(activeLeases);
}

export function summarizeUnits(states: UnitDisplayState[]): UnitSummary {
  return states.reduce<UnitSummary>(
    (summary, state) => {
      if (state.status === 'VACANT' || state.status === 'AVAILABLE') summary.vacant += 1;
      else if (state.hasOverdueBills) summary.overdue += 1;
      else summary.settled += 1;
      return summary;
    },
    { total: states.length, settled: 0, overdue: 0, vacant: 0 },
  );
}
