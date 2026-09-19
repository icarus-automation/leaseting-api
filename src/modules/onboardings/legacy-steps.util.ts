import { BillType } from '@prisma/client';

import { ChargeLineDTO, OnboardingStepKey } from './dto/onboarding-step.dto';

interface StepEntry {
  completedAt: string;
  data: Record<string, unknown>;
}

type StepsState = Partial<Record<OnboardingStepKey, StepEntry>>;

interface LegacyLeaseTerms {
  unitId?: string;
  startDate?: string;
  endDate?: string;
  monthlyRent?: number;
  dueDay?: number;
  advanceMonths?: number;
  depositMonths?: number;
}

interface ItemisedDeposit {
  advanceMonths?: number;
  holdsDeposit?: boolean;
  deposits?: { amount?: number }[];
}

function isLegacyLeaseTerms(data: Record<string, unknown>): boolean {
  return 'monthlyRent' in data || 'unitId' in data || 'depositMonths' in data;
}

function line(name: string, billType: BillType, amount: number): ChargeLineDTO {
  return { name, billType, amount };
}

function monthsFor(amount: number, monthlyRent: number): number {
  if (amount <= 0 || monthlyRent <= 0) return 0;
  return Math.min(12, Math.max(1, Math.round(amount / monthlyRent)));
}

export function normalizeLegacyStepsState(stepsState: StepsState): StepsState {
  const next = normalizeItemisedDeposit({ ...stepsState });

  const legacyEntry = next['lease-terms'];
  if (!legacyEntry || !isLegacyLeaseTerms(legacyEntry.data)) return next;

  const legacy = legacyEntry.data as LegacyLeaseTerms;
  const { completedAt } = legacyEntry;
  const monthlyRent = legacy.monthlyRent ?? 0;
  const advanceMonths = legacy.advanceMonths ?? 1;
  const depositMonths = legacy.depositMonths ?? 0;

  if (legacy.unitId && legacy.startDate && legacy.endDate) {
    next.overview = {
      completedAt,
      data: { unitId: legacy.unitId, startDate: legacy.startDate, endDate: legacy.endDate },
    };
  } else {
    delete next.overview;
  }

  next['lease-terms'] = {
    completedAt,
    data: {
      dueDay: legacy.dueDay ?? 5,
      charges: [line('Monthly Rent', BillType.RENT, monthlyRent)],
    },
  };

  next.deposit = {
    completedAt,
    data: {
      collectsAdvance: advanceMonths > 0,
      advanceMonths,
      holdsDeposit: depositMonths > 0,
      depositMonths,
    },
  };

  return next;
}

function normalizeItemisedDeposit(stepsState: StepsState): StepsState {
  const entry = stepsState.deposit;
  if (!entry || !('deposits' in entry.data)) return stepsState;

  const legacy = entry.data as ItemisedDeposit;
  const charges = (stepsState['lease-terms']?.data as { charges?: { amount?: number }[] } | undefined)?.charges;
  const monthlyRent = (charges ?? []).reduce((total, charge) => total + (charge.amount ?? 0), 0);
  const depositTotal = (legacy.deposits ?? []).reduce((total, item) => total + (item.amount ?? 0), 0);
  const advanceMonths = legacy.advanceMonths ?? 0;

  stepsState.deposit = {
    completedAt: entry.completedAt,
    data: {
      collectsAdvance: advanceMonths > 0,
      advanceMonths,
      holdsDeposit: legacy.holdsDeposit === true && depositTotal > 0,
      depositMonths: legacy.holdsDeposit === true ? monthsFor(depositTotal, monthlyRent) : 0,
    },
  };
  return stepsState;
}
