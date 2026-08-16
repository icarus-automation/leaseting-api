// Unit occupancy/payment state is never stored - it is derived at read time
// from active leases and overdue bills. Mockup color mapping (frontend):
// VACANT -> white, OCCUPIED + hasOverdueBills -> red, OCCUPIED -> green.
export type UnitOccupancyStatus = 'OCCUPIED' | 'VACANT';

export interface UnitDisplayState {
  status: UnitOccupancyStatus;
  hasOverdueBills: boolean;
}

export interface UnitSummary {
  total: number;
  settled: number; // occupied, no overdue bills (green)
  overdue: number; // occupied with overdue bills (red)
  vacant: number; // no active lease (white)
}

export function deriveUnitState(activeLeases: { bills: { id: string }[] }[]): UnitDisplayState {
  const activeLease = activeLeases[0];
  if (!activeLease) return { status: 'VACANT', hasOverdueBills: false };
  return { status: 'OCCUPIED', hasOverdueBills: activeLease.bills.length > 0 };
}

export function summarizeUnits(states: UnitDisplayState[]): UnitSummary {
  return states.reduce<UnitSummary>(
    (summary, state) => {
      if (state.status === 'VACANT') summary.vacant += 1;
      else if (state.hasOverdueBills) summary.overdue += 1;
      else summary.settled += 1;
      return summary;
    },
    { total: states.length, settled: 0, overdue: 0, vacant: 0 },
  );
}
