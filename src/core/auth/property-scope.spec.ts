import { ForbiddenException } from '@nestjs/common';
import { KitEventStatus } from '@prisma/client';

import { PROPERTY_SCOPE_ERROR_CODES, PropertyScope } from './property-scope';
import { limitedTo, propertyScopeServiceFor } from './property-scope.fixture';

const A = 'property-a';
const B = 'property-b';

/** The error body a refusal carries, for asserting the code the client switches on. */
async function refusalOf(promise: Promise<unknown>): Promise<{ status: number; code?: string }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ForbiddenException) {
      return { status: error.getStatus(), code: (error.getResponse() as { code?: string }).code };
    }
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('PropertyScope', () => {
  describe('forMember', () => {
    it('limits a member to the listed properties, once each', () => {
      const scope = PropertyScope.forMember('member', [A, A, B]);

      expect(scope.isLimited).toBe(true);
      expect(scope.propertyIds).toEqual([A, B]);
    });

    it('gives every property for an empty list', () => {
      expect(PropertyScope.forMember('member', [])).toBe(PropertyScope.ALL);
    });

    it('never limits an owner, whatever is stored', () => {
      expect(PropertyScope.forMember('owner', [A])).toBe(PropertyScope.ALL);
    });
  });

  describe('includes and covers', () => {
    it('reaches only listed properties when limited', () => {
      const scope = limitedTo(A);

      expect(scope.includes(A)).toBe(true);
      expect(scope.includes(B)).toBe(false);
      expect(scope.includes(null)).toBe(false);
    });

    it('reaches every property, and every list, when unlimited', () => {
      expect(PropertyScope.ALL.includes(B)).toBe(true);
      expect(PropertyScope.ALL.covers([A, B])).toBe(true);
      expect(PropertyScope.ALL.covers([])).toBe(true);
    });

    it('covers a list within its own, but not "every property"', () => {
      const scope = limitedTo(A, B);

      expect(scope.covers([A])).toBe(true);
      expect(scope.covers([A, 'property-c'])).toBe(false);
      expect(scope.covers([])).toBe(false);
    });

    it('reaches nothing without a membership', () => {
      expect(PropertyScope.NONE.isLimited).toBe(true);
      expect(PropertyScope.NONE.includes(A)).toBe(false);
    });
  });

  describe('refusals', () => {
    it('answers 403 PROPERTY_ACCESS_DENIED outside the limits', () => {
      expect(() => limitedTo(A).assertIncludes(B)).toThrow(ForbiddenException);
      expect(() => limitedTo(A).assertIncludes(A)).not.toThrow();
      expect(() => PropertyScope.ALL.assertIncludes(B)).not.toThrow();
    });

    it('answers 403 ALL_PROPERTIES_REQUIRED to a limited caller for organization-wide changes', async () => {
      await expect(refusalOf(Promise.resolve().then(() => limitedTo(A).assertUnlimited()))).resolves.toEqual({
        status: 403,
        code: PROPERTY_SCOPE_ERROR_CODES.allPropertiesRequired,
      });
      expect(() => PropertyScope.ALL.assertUnlimited()).not.toThrow();
    });
  });

  describe('where builders', () => {
    const inA = { in: [A] };

    it('leave queries untouched without limits', () => {
      const where = { isArchived: false };

      expect(PropertyScope.ALL.propertyWhere(where)).toBe(where);
      expect(PropertyScope.ALL.leaseWhere()).toEqual({});
      const active = { status: KitEventStatus.ACTIVE };
      expect(PropertyScope.ALL.kitEventWhere(active, [B])).toBe(active);
    });

    it('narrow each property-bound model through its relation, keeping the caller filter', () => {
      const scope = limitedTo(A);

      expect(scope.propertyWhere({ isArchived: false })).toEqual({ AND: [{ isArchived: false }, { id: inA }] });
      expect(scope.unitWhere()).toEqual({ AND: [{}, { propertyId: inA }] });
      expect(scope.leaseWhere()).toEqual({ AND: [{}, { unit: { propertyId: inA } }] });
      const billInScope = {
        OR: [{ lease: { unit: { propertyId: inA } } }, { ownership: { unit: { propertyId: inA } } }],
      };
      expect(scope.billWhere()).toEqual({ AND: [{}, billInScope] });
      expect(scope.paymentWhere()).toEqual({ AND: [{}, { bill: billInScope }] });
      expect(scope.paymentSubmissionWhere()).toEqual({
        AND: [{}, { bill: billInScope }],
      });
      expect(scope.parkingSessionWhere()).toEqual({ AND: [{}, { terminal: { propertyId: inA } }] });
    });

    it('keeps a caller filter on the same relation instead of overwriting it', () => {
      const where = limitedTo(A).leaseWhere({ unit: { propertyId: B } });

      expect(where).toEqual({ AND: [{ unit: { propertyId: B } }, { unit: { propertyId: inA } }] });
    });

    it('keeps unplaced tenants, onboardings without a unit, and organization-wide destinations and notices visible', () => {
      const scope = limitedTo(A);

      expect(scope.residentWhere()).toEqual({
        AND: [
          {},
          {
            OR: [
              { AND: [{ leases: { none: {} } }, { ownerships: { none: {} } }] },
              { leases: { some: { unit: { propertyId: inA } } } },
              { ownerships: { some: { unit: { propertyId: inA } } } },
              { onboardings: { some: { unit: { propertyId: inA } } } },
            ],
          },
        ],
      });
      expect(scope.onboardingWhere()).toEqual({
        AND: [{}, { OR: [{ unitId: null }, { unit: { propertyId: inA } }] }],
      });
      const inAOrEveryProperty = { AND: [{}, { OR: [{ propertyId: null }, { propertyId: inA }] }] };
      expect(scope.paymentDestinationWhere()).toEqual(inAOrEveryProperty);
      expect(scope.announcementWhere()).toEqual(inAOrEveryProperty);
    });

    it('shows a Kit event only when every property it concerns is within the limits', () => {
      expect(limitedTo(A).kitEventWhere({ status: KitEventStatus.ACTIVE }, [B])).toEqual({
        AND: [
          { status: KitEventStatus.ACTIVE },
          { propertyIds: { hasSome: [A] } },
          { NOT: { propertyIds: { hasSome: [B] } } },
        ],
      });
    });
  });
});

describe('PropertyScopeService', () => {
  const tenantPrismaCounting = (count: number) => {
    const residentCount = jest.fn().mockResolvedValue(count);
    const terminalFindFirst = jest.fn().mockResolvedValue({ propertyId: B });
    return {
      residentCount,
      terminalFindFirst,
      tenantPrisma: { client: { resident: { count: residentCount }, parkingTerminal: { findFirst: terminalFindFirst } } },
    };
  };

  it('refuses a property outside the limits and returns the scope otherwise', async () => {
    const service = propertyScopeServiceFor(limitedTo(A));

    await expect(refusalOf(service.assertProperty(B))).resolves.toEqual({
      status: 403,
      code: PROPERTY_SCOPE_ERROR_CODES.accessDenied,
    });
    await expect(service.assertProperty(A)).resolves.toMatchObject({ isLimited: true });
  });

  it('lets an unlimited caller and an owner reach any property', async () => {
    await expect(propertyScopeServiceFor().assertProperty(B)).resolves.toBe(PropertyScope.ALL);
    await expect(propertyScopeServiceFor(PropertyScope.forMember('owner', [A])).assertProperty(B)).resolves.toBe(
      PropertyScope.ALL,
    );
    await expect(propertyScopeServiceFor().assertAllProperties()).resolves.toBe(PropertyScope.ALL);
  });

  it('checks a tenant against the scope in the database, and only when limited', async () => {
    const outside = tenantPrismaCounting(0);
    await expect(
      refusalOf(propertyScopeServiceFor(limitedTo(A), outside.tenantPrisma).assertResident('resident-b')),
    ).resolves.toMatchObject({ status: 403 });
    expect(outside.residentCount).toHaveBeenCalledWith({ where: limitedTo(A).residentWhere({ id: 'resident-b' }) });

    const unlimited = tenantPrismaCounting(0);
    await expect(propertyScopeServiceFor(PropertyScope.ALL, unlimited.tenantPrisma).assertResident('resident-b')).resolves.toBe(
      PropertyScope.ALL,
    );
    expect(unlimited.residentCount).not.toHaveBeenCalled();
  });

  it('refuses a parking filter on a property, or a terminal at one, outside the limits', async () => {
    const db = tenantPrismaCounting(1);
    const service = propertyScopeServiceFor(limitedTo(A), db.tenantPrisma);

    await expect(refusalOf(service.assertParkingFilter({ propertyId: B }))).resolves.toMatchObject({ status: 403 });
    await expect(refusalOf(service.assertParkingFilter({ terminalId: 'terminal-b' }))).resolves.toMatchObject({
      status: 403,
    });
    await expect(service.assertParkingFilter({ propertyId: A })).resolves.toMatchObject({ isLimited: true });
  });
});
