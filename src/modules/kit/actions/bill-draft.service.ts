import { HttpException, Injectable, Logger } from '@nestjs/common';
import { BillType, ChargeItemSystemKey, KitActionType, Prisma } from '@prisma/client';

import { dateOnlyToday } from '../../../common/utils/date.util';
import type { Permission } from '../../../core/auth/permissions';
import type { PropertyScope } from '../../../core/auth/property-scope';
import { TenantPrismaService } from '../../../core/database/tenant-prisma.service';
import { BILL_TYPE_LABELS, MANUAL_BILL_TYPE_MESSAGE, MANUAL_BILL_TYPES, billTypesLabelled } from '../../bills/bill-type-labels.const';
import { OWNERSHIP_DEPOSIT_REFUSAL, manualBillChargeRefusal } from '../../charge-items/charge-item.rules';
import { assertLeaseBillsType, assertOwnershipBillsType } from '../../leases/lease-utility-billing.util';
import { fullName } from '../../reports/report-format.util';
import { sameName } from '../data/dataset-search.util';
import type { DatasetContext } from '../data/dataset.types';
import { type UnresolvedProperty, cleanUnitNo, matchProperty } from '../data/kit-lookup';
import { findResidentsNamed, type KitResident } from '../residents/resident-lookup';
import { pickNamedResidents } from '../residents/resident-match.util';
import type { BillProposal, ManualBillType } from './bill-proposal';
import { mayRunAction } from './kit-action-proposal';

/** Enough for any organization's charge list. */
const CHARGE_ITEM_SCAN_LIMIT = 500;
/** Billing sources one draft weighs before it asks which one. */
const SOURCE_LIMIT = 20;
/** Charge names offered back when a typed one matches none. */
const KNOWN_CHARGES_SHOWN = 12;

/** What the user asked to bill, as the model passed it. Names are as typed; no ids. */
export interface BillDraftInput {
  tenant?: string;
  unit?: string;
  property?: string;
  charge?: string;
  type?: ManualBillType;
  amount?: number;
  dueDate?: string;
  notes?: string;
}

/** Who is asking, and where they may look. */
export interface BillDraftRequest {
  propertyScope: PropertyScope;
  permissions?: readonly Permission[];
  /** Tenants the user picked with @. */
  residents: readonly KitResident[];
  recentResidentIds: readonly string[];
}

export type BillDraftField = 'tenant' | 'charge' | 'amount' | 'dueDate';

/** Somewhere a bill can be raised: a current or upcoming lease, or an ownership that has not ended. */
export interface BillingSourceOption {
  kind: 'lease' | 'ownership';
  id: string;
  resident: KitResident;
  unit: { id: string; unitNo: string };
  property: { id: string; name: string };
  startDate: Date;
  billsElectricity: boolean;
  billsWater: boolean;
}

export type BillDraftOutcome =
  | { kind: 'proposal'; proposal: BillProposal }
  | { kind: 'forbidden' }
  | { kind: 'missing'; fields: BillDraftField[] }
  | { kind: 'property'; match: UnresolvedProperty }
  | { kind: 'no_tenant'; search: string }
  | { kind: 'ambiguous_tenant'; search: string; candidates: KitResident[] }
  | { kind: 'no_source'; who: string }
  | { kind: 'ambiguous_source'; who: string; options: BillingSourceOption[] }
  | { kind: 'no_charge'; search: string; known: string[] }
  | { kind: 'ambiguous_charge'; search: string; candidates: string[] }
  | { kind: 'refused'; reason: string }
  | { kind: 'unavailable' };

interface ChargeItemRow {
  id: string;
  name: string;
  billType: BillType;
  systemKey: ChargeItemSystemKey | null;
  isArchived: boolean;
  isDeposit: boolean;
}

/** What the bill is for: a charge item or a bill type, and whether it is a refundable deposit. */
type ResolvedCharge = { type: ManualBillType; label: string; chargeItemId: string | null; isDeposit: boolean };

type ChargeOutcome =
  | { kind: 'charge'; charge: ResolvedCharge }
  | Extract<BillDraftOutcome, { kind: 'missing' | 'no_charge' | 'ambiguous_charge' | 'refused' }>;

/** A draft with everything a bill needs said, though not yet looked up. */
type CompleteDraftInput = BillDraftInput & { amount: number; dueDate: string };

type ResidentsOutcome =
  | { kind: 'residents'; ids: string[] | null }
  | Extract<BillDraftOutcome, { kind: 'no_tenant' | 'ambiguous_tenant' }>;

const SOURCE_SELECT = {
  id: true,
  startDate: true,
  billsElectricity: true,
  billsWater: true,
  resident: { select: { id: true, firstName: true, lastName: true } },
  unit: { select: { id: true, unitNo: true, property: { select: { id: true, name: true } } } },
} as const;

type SourceRow = Prisma.LeaseGetPayload<{ select: typeof SOURCE_SELECT }>;

/**
 * Turns what the user asked to bill into a bill proposal, or into the question
 * Kit asks back. It reads within the asker's properties and creates nothing: a
 * proposal is created as a bill only when the user confirms it.
 */
@Injectable()
export class KitBillDraftService {
  private readonly logger = new Logger(KitBillDraftService.name);

  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  async draftBill(request: BillDraftRequest, input: BillDraftInput): Promise<BillDraftOutcome> {
    if (!mayRunAction(KitActionType.CREATE_BILL, request.permissions)) return { kind: 'forbidden' };
    const missing = missingFields(input, request.residents);
    if (missing.length > 0 || !isComplete(input)) return { kind: 'missing', fields: missing };

    try {
      return await this.resolveDraft(request, input);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.error(`Kit bill draft failed: ${reason}`, error instanceof Error ? error.stack : undefined);
      return { kind: 'unavailable' };
    }
  }

  private async resolveDraft(request: BillDraftRequest, input: CompleteDraftInput): Promise<BillDraftOutcome> {
    const lookup = this.lookupFor(request);
    const charged = await this.resolveCharge(lookup, input);
    if (charged.kind !== 'charge') return charged;
    const { charge } = charged;

    const property = input.property ? await matchProperty(lookup, input.property) : null;
    if (property && property.kind !== 'found') return { kind: 'property', match: property };

    const residents = await this.billedResidents(lookup, request, input);
    if (residents.kind !== 'residents') return residents;

    const who = input.tenant ?? request.residents[0]?.name ?? `unit ${cleanUnitNo(input.unit ?? '')}`;
    const sources = await this.billingSources(lookup, residents.ids, input.unit, property?.property.id);
    const eligible = charge.isDeposit ? sources.filter((source) => source.kind === 'lease') : sources;
    if (eligible.length === 0) {
      return sources.length > 0 ? { kind: 'refused', reason: OWNERSHIP_DEPOSIT_REFUSAL } : { kind: 'no_source', who };
    }
    if (eligible.length > 1) {
      const people = uniqueResidents(eligible);
      return people.length > 1
        ? { kind: 'ambiguous_tenant', search: who, candidates: people }
        : { kind: 'ambiguous_source', who, options: eligible };
    }

    const [source] = eligible;
    const refusal = utilityRefusal(source, charge.type);
    if (refusal) return { kind: 'refused', reason: refusal };
    return { kind: 'proposal', proposal: toProposal(source, charge, input) };
  }

  /** A charge item the user named, else a bill type named in words or passed as a type. */
  private async resolveCharge(lookup: DatasetContext, input: BillDraftInput): Promise<ChargeOutcome> {
    if (!input.charge) {
      return input.type ? { kind: 'charge', charge: typeCharge(input.type) } : { kind: 'missing', fields: ['charge'] };
    }

    const items = await lookup.client.chargeItem.findMany({
      where: { organizationId: lookup.organizationId },
      orderBy: { name: 'asc' },
      take: CHARGE_ITEM_SCAN_LIMIT,
      select: { id: true, name: true, billType: true, systemKey: true, isArchived: true, isDeposit: true },
    });
    const matches = matchChargeItems(items, input.charge);
    if (matches.length === 1) return itemCharge(matches[0]);
    if (matches.length > 1) {
      return { kind: 'ambiguous_charge', search: input.charge, candidates: matches.map((item) => item.name) };
    }

    const types = billTypesLabelled(input.charge).filter(isManualBillType);
    if (types.length === 1) return { kind: 'charge', charge: typeCharge(types[0]) };
    if (input.type) return { kind: 'charge', charge: typeCharge(input.type) };
    return {
      kind: 'no_charge',
      search: input.charge,
      known: items
        .filter((item) => !item.isArchived && (!item.systemKey || item.isDeposit))
        .slice(0, KNOWN_CHARGES_SHOWN)
        .map((item) => item.name),
    };
  }

  /**
   * Who is billed, by id: the tenant picked with @, else the one the typed name
   * means. A name several people share stays open when a unit can settle it.
   * Null means anyone, for a bill asked by unit alone.
   */
  private async billedResidents(
    lookup: DatasetContext,
    request: BillDraftRequest,
    input: BillDraftInput,
  ): Promise<ResidentsOutcome> {
    const picked = request.residents;
    if (picked.length > 0) {
      const named = input.tenant ? picked.filter((resident) => sameName(resident.name, input.tenant ?? '')) : [];
      if (picked.length === 1) return { kind: 'residents', ids: [picked[0].id] };
      if (named.length === 1) return { kind: 'residents', ids: [named[0].id] };
      const search = input.tenant ?? picked.map((resident) => resident.name).join(', ');
      return { kind: 'ambiguous_tenant', search, candidates: [...picked] };
    }
    if (!input.tenant) return { kind: 'residents', ids: null };

    const candidates = await findResidentsNamed(lookup, input.tenant);
    const pick = pickNamedResidents(candidates, input.tenant, {
      single: true,
      recentResidentIds: request.recentResidentIds,
    });
    switch (pick.kind) {
      case 'found':
        return { kind: 'residents', ids: pick.residents.map((resident) => resident.id) };
      case 'no_match':
        return { kind: 'no_tenant', search: input.tenant };
      case 'ambiguous':
        return input.unit
          ? { kind: 'residents', ids: pick.candidates.map((resident) => resident.id) }
          : { kind: 'ambiguous_tenant', search: input.tenant, candidates: pick.candidates };
    }
  }

  /**
   * Current and upcoming leases, and ownerships that have not ended, within the
   * asker's properties. A past lease is billed from its own page in Leases.
   */
  private async billingSources(
    lookup: DatasetContext,
    residentIds: string[] | null,
    unitNo: string | undefined,
    propertyId: string | undefined,
  ): Promise<BillingSourceOption[]> {
    const { client, organizationId, propertyScope } = lookup;
    const today = dateOnlyToday();
    const unit: Prisma.UnitWhereInput = {
      ...(unitNo ? { unitNo: { equals: cleanUnitNo(unitNo), mode: 'insensitive' } } : {}),
      ...(propertyId ? { propertyId } : {}),
    };
    const resident: Prisma.LeaseWhereInput = {
      resident: { isArchived: false },
      ...(residentIds ? { residentId: { in: residentIds } } : {}),
    };

    const [leases, ownerships] = await Promise.all([
      client.lease.findMany({
        where: propertyScope.leaseWhere({ organizationId, terminatedAt: null, endDate: { gte: today }, unit, ...resident }),
        orderBy: { startDate: 'asc' },
        take: SOURCE_LIMIT,
        select: SOURCE_SELECT,
      }),
      client.unitOwnership.findMany({
        where: propertyScope.ownershipWhere({
          organizationId,
          OR: [{ endDate: null }, { endDate: { gte: today } }],
          unit,
          resident: { isArchived: false },
          ...(residentIds ? { residentId: { in: residentIds } } : {}),
        }),
        orderBy: { startDate: 'asc' },
        take: SOURCE_LIMIT,
        select: SOURCE_SELECT,
      }),
    ]);
    return [...leases.map((row) => toSource('lease', row)), ...ownerships.map((row) => toSource('ownership', row))];
  }

  private lookupFor(request: BillDraftRequest): DatasetContext {
    return {
      client: this.tenantPrisma.client,
      organizationId: this.tenantPrisma.organizationId,
      propertyScope: request.propertyScope,
    };
  }
}

/** Everything the user still has to say, all at once, so Kit asks one question. */
function missingFields(input: BillDraftInput, picked: readonly KitResident[]): BillDraftField[] {
  return [
    !input.tenant && !input.unit && picked.length === 0 ? 'tenant' : null,
    !input.charge && !input.type ? 'charge' : null,
    input.amount === undefined ? 'amount' : null,
    input.dueDate === undefined ? 'dueDate' : null,
  ].filter((field): field is BillDraftField => field !== null);
}

function isComplete(input: BillDraftInput): input is CompleteDraftInput {
  return input.amount !== undefined && input.dueDate !== undefined;
}

function isManualBillType(type: BillType): type is ManualBillType {
  return MANUAL_BILL_TYPES.includes(type);
}

function typeCharge(type: ManualBillType): ResolvedCharge {
  return { type, label: BILL_TYPE_LABELS[type], chargeItemId: null, isDeposit: false };
}

/**
 * The charge items a typed name means: the one named exactly, archived or not,
 * so an archived item is refused by name. Else live items whose name holds
 * every word typed.
 */
export function matchChargeItems<T extends Pick<ChargeItemRow, 'name' | 'isArchived'>>(items: readonly T[], search: string): T[] {
  const exact = items.filter((item) => sameName(item.name, search));
  if (exact.length > 0) return exact;
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  return items.filter((item) => !item.isArchived && words.every((word) => item.name.toLowerCase().includes(word)));
}

/** A charge item as a bill: a deposit item bills a refundable deposit, any other the manual bill it names. */
function itemCharge(item: ChargeItemRow): ChargeOutcome {
  if (item.isDeposit) {
    if (item.isArchived) {
      return { kind: 'refused', reason: `${item.name} is archived. Restore it in Settings › Charge items first.` };
    }
    if (!isManualBillType(item.billType)) return { kind: 'refused', reason: MANUAL_BILL_TYPE_MESSAGE };
    return { kind: 'charge', charge: { type: item.billType, label: item.name, chargeItemId: item.id, isDeposit: true } };
  }
  const refusal = manualBillChargeRefusal(item);
  if (refusal) return { kind: 'refused', reason: refusal };
  if (!isManualBillType(item.billType)) return { kind: 'refused', reason: MANUAL_BILL_TYPE_MESSAGE };
  return { kind: 'charge', charge: { type: item.billType, label: item.name, chargeItemId: item.id, isDeposit: false } };
}

/** The Bills page's own refusal for electricity or water a lease or ownership does not bill. */
function utilityRefusal(source: BillingSourceOption, type: BillType): string | null {
  try {
    if (source.kind === 'lease') assertLeaseBillsType(source, type);
    else assertOwnershipBillsType(source, type);
    return null;
  } catch (error) {
    if (error instanceof HttpException) return error.message;
    throw error;
  }
}

function toSource(kind: BillingSourceOption['kind'], row: SourceRow): BillingSourceOption {
  return {
    kind,
    id: row.id,
    resident: {
      id: row.resident.id,
      name: fullName(row.resident),
      unitNo: row.unit.unitNo,
      propertyName: row.unit.property.name,
    },
    unit: { id: row.unit.id, unitNo: row.unit.unitNo },
    property: { id: row.unit.property.id, name: row.unit.property.name },
    startDate: row.startDate,
    billsElectricity: row.billsElectricity,
    billsWater: row.billsWater,
  };
}

function uniqueResidents(sources: readonly BillingSourceOption[]): KitResident[] {
  const byId = new Map(sources.map((source) => [source.resident.id, source.resident]));
  return [...byId.values()];
}

function toProposal(source: BillingSourceOption, charge: ResolvedCharge, input: CompleteDraftInput): BillProposal {
  const fields = {
    type: charge.type,
    label: charge.label,
    amount: input.amount,
    dueDate: input.dueDate,
    notes: input.notes?.trim() || null,
    tenant: { id: source.resident.id, name: source.resident.name },
    unit: source.unit,
    property: source.property,
  };
  if (source.kind === 'ownership') return { kind: 'OWNERSHIP', ownershipId: source.id, chargeItemId: charge.chargeItemId, ...fields };
  if (charge.isDeposit && charge.chargeItemId) {
    return { kind: 'DEPOSIT', leaseId: source.id, chargeItemId: charge.chargeItemId, ...fields };
  }
  return { kind: 'LEASE', leaseId: source.id, chargeItemId: charge.chargeItemId, ...fields };
}
