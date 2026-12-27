import { ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { billSourceUnitWhere } from '../../modules/bills/bill-source';
import { roleNamesOf } from './permissions';

const OWNER_ROLE = 'owner';

export const PROPERTY_SCOPE_ERROR_CODES = {
  accessDenied: 'PROPERTY_ACCESS_DENIED',
  allPropertiesRequired: 'ALL_PROPERTIES_REQUIRED',
} as const;

export const PROPERTY_SCOPE_MESSAGES = {
  accessDenied: "You don't have access to this property.",
  allPropertiesRequired: 'Only someone with access to every property can do this. Ask an owner or an admin.',
} as const;

/** 403 for a record, or a filter, on a property outside the caller's limits. */
export const propertyAccessDenied = (): ForbiddenException =>
  new ForbiddenException({
    error: 'Forbidden',
    code: PROPERTY_SCOPE_ERROR_CODES.accessDenied,
    message: PROPERTY_SCOPE_MESSAGES.accessDenied,
  });

/** 403 for a change that reaches every property, such as adding one. */
export const allPropertiesRequired = (): ForbiddenException =>
  new ForbiddenException({
    error: 'Forbidden',
    code: PROPERTY_SCOPE_ERROR_CODES.allPropertiesRequired,
    message: PROPERTY_SCOPE_MESSAGES.allPropertiesRequired,
  });

/**
 * The properties a caller may work with in their active organization. Owners,
 * and anyone whose property limits are empty, reach every property; everyone
 * else only the listed ones.
 *
 * The `...Where` builders narrow a query on each property-bound model. They
 * always combine with the caller's own filter through `AND`, so a filter on
 * the same relation (say `unit: { propertyId }`) is kept, not overwritten.
 */
export class PropertyScope {
  static readonly ALL = new PropertyScope(null);

  /** No property at all: a caller without an active membership here. */
  static readonly NONE = new PropertyScope([]);

  private constructor(private readonly ids: readonly string[] | null) {}

  /** A member's scope from their role and stored limits. */
  static forMember(role: string | null | undefined, propertyIds: readonly string[]): PropertyScope {
    if (roleNamesOf(role).includes(OWNER_ROLE) || propertyIds.length === 0) return PropertyScope.ALL;
    return new PropertyScope([...new Set(propertyIds)]);
  }

  /** True when the caller is limited to specific properties. */
  get isLimited(): boolean {
    return this.ids !== null;
  }

  /** The properties the caller is limited to, or null for every property. */
  get propertyIds(): readonly string[] | null {
    return this.ids;
  }

  includes(propertyId: string | null | undefined): boolean {
    if (this.ids === null) return true;
    return Boolean(propertyId) && this.ids.includes(propertyId as string);
  }

  /**
   * True when the caller reaches every one of `propertyIds`. An empty list
   * means every property, so only an unlimited caller covers it.
   */
  covers(propertyIds: readonly string[]): boolean {
    if (this.ids === null) return true;
    return propertyIds.length > 0 && propertyIds.every((propertyId) => this.includes(propertyId));
  }

  assertIncludes(propertyId: string | null | undefined): void {
    if (!this.includes(propertyId)) throw propertyAccessDenied();
  }

  /** For changes that reach every property: adding one, or editing something organization-wide. */
  assertUnlimited(): void {
    if (this.isLimited) throw allPropertiesRequired();
  }

  propertyWhere(where: Prisma.PropertyWhereInput = {}): Prisma.PropertyWhereInput {
    return this.ids === null ? where : { AND: [where, { id: this.inScope() }] };
  }

  floorWhere(where: Prisma.FloorWhereInput = {}): Prisma.FloorWhereInput {
    return this.ids === null ? where : { AND: [where, { propertyId: this.inScope() }] };
  }

  unitWhere(where: Prisma.UnitWhereInput = {}): Prisma.UnitWhereInput {
    return this.ids === null ? where : { AND: [where, { propertyId: this.inScope() }] };
  }

  leaseWhere(where: Prisma.LeaseWhereInput = {}): Prisma.LeaseWhereInput {
    return this.ids === null ? where : { AND: [where, this.leaseInScope()] };
  }

  ownershipWhere(where: Prisma.UnitOwnershipWhereInput = {}): Prisma.UnitOwnershipWhereInput {
    return this.ids === null ? where : { AND: [where, { unit: { propertyId: this.inScope() } }] };
  }

  /** A bill belongs to the property of its billing source's unit. */
  billWhere(where: Prisma.BillWhereInput = {}): Prisma.BillWhereInput {
    return this.ids === null ? where : { AND: [where, this.billInScope()] };
  }

  paymentWhere(where: Prisma.PaymentWhereInput = {}): Prisma.PaymentWhereInput {
    return this.ids === null ? where : { AND: [where, { bill: this.billInScope() }] };
  }

  /**
   * A resident belongs to the properties of their leases and move-in
   * onboardings. A resident with no lease yet is not tied to any property, so
   * everyone sees them: that is how limited staff add and onboard newcomers.
   */
  residentWhere(where: Prisma.ResidentWhereInput = {}): Prisma.ResidentWhereInput {
    return this.ids === null ? where : { AND: [where, this.residentInScope()] };
  }

  residentDocumentWhere(where: Prisma.ResidentDocumentWhereInput = {}): Prisma.ResidentDocumentWhereInput {
    return this.ids === null ? where : { AND: [where, { resident: this.residentInScope() }] };
  }

  /** An onboarding with no unit chosen yet is not tied to any property. */
  onboardingWhere(where: Prisma.ResidentOnboardingWhereInput = {}): Prisma.ResidentOnboardingWhereInput {
    if (this.ids === null) return where;
    return { AND: [where, { OR: [{ unitId: null }, { unit: { propertyId: this.inScope() } }] }] };
  }

  maintenanceRequestWhere(where: Prisma.MaintenanceRequestWhereInput = {}): Prisma.MaintenanceRequestWhereInput {
    return this.ids === null ? where : { AND: [where, { unit: { propertyId: this.inScope() } }] };
  }

  /** A submission belongs to the property of the bill it pays. */
  paymentSubmissionWhere(where: Prisma.PaymentSubmissionWhereInput = {}): Prisma.PaymentSubmissionWhereInput {
    return this.ids === null ? where : { AND: [where, { bill: this.billInScope() }] };
  }

  soaStatementWhere(where: Prisma.SoaStatementWhereInput = {}): Prisma.SoaStatementWhereInput {
    if (this.ids === null) return where;
    return {
      AND: [
        where,
        {
          OR: [
            { lease: this.leaseInScope() },
            { ownership: { unit: { propertyId: this.inScope() } } },
          ],
        },
      ],
    };
  }

  /** A destination without a property is organization-wide: every property's residents pay into it. */
  paymentDestinationWhere(where: Prisma.PaymentDestinationWhereInput = {}): Prisma.PaymentDestinationWhereInput {
    if (this.ids === null) return where;
    return { AND: [where, { OR: [{ propertyId: null }, { propertyId: this.inScope() }] }] };
  }

  /** A notice without a property is organization-wide: every property's residents read it. */
  announcementWhere(where: Prisma.AnnouncementWhereInput = {}): Prisma.AnnouncementWhereInput {
    if (this.ids === null) return where;
    return { AND: [where, { OR: [{ propertyId: null }, { propertyId: this.inScope() }] }] };
  }

  parkingTerminalWhere(where: Prisma.ParkingTerminalWhereInput = {}): Prisma.ParkingTerminalWhereInput {
    return this.ids === null ? where : { AND: [where, { propertyId: this.inScope() }] };
  }

  parkingShiftWhere(where: Prisma.ParkingShiftWhereInput = {}): Prisma.ParkingShiftWhereInput {
    return this.ids === null ? where : { AND: [where, { terminal: { propertyId: this.inScope() } }] };
  }

  parkingSessionWhere(where: Prisma.ParkingSessionWhereInput = {}): Prisma.ParkingSessionWhereInput {
    return this.ids === null ? where : { AND: [where, { terminal: { propertyId: this.inScope() } }] };
  }

  parkingPassWhere(where: Prisma.ParkingPassWhereInput = {}): Prisma.ParkingPassWhereInput {
    return this.ids === null ? where : { AND: [where, { propertyId: this.inScope() }] };
  }

  /**
   * A Kit event concerns one or more properties (`KitEvent.propertyIds`). A
   * limited caller sees it only when they reach every one of them, so an
   * overdue notice that adds up two properties' bills stays with whoever
   * covers both. `outsidePropertyIds` are the organization's other properties.
   */
  kitEventWhere(
    where: Prisma.KitEventWhereInput,
    outsidePropertyIds: readonly string[],
  ): Prisma.KitEventWhereInput {
    if (this.ids === null) return where;
    return {
      AND: [
        where,
        { propertyIds: { hasSome: [...this.ids] } },
        { NOT: { propertyIds: { hasSome: [...outsidePropertyIds] } } },
      ],
    };
  }

  private inScope(): Prisma.StringFilter {
    return { in: [...(this.ids ?? [])] };
  }

  private leaseInScope(): Prisma.LeaseWhereInput {
    return { unit: { propertyId: this.inScope() } };
  }

  private billInScope(): Prisma.BillWhereInput {
    return billSourceUnitWhere({ propertyId: this.inScope() });
  }

  private residentInScope(): Prisma.ResidentWhereInput {
    return {
      OR: [
        { AND: [{ leases: { none: {} } }, { ownerships: { none: {} } }] },
        { leases: { some: this.leaseInScope() } },
        { ownerships: { some: { unit: { propertyId: this.inScope() } } } },
        { onboardings: { some: { unit: { propertyId: this.inScope() } } } },
      ],
    };
  }
}
