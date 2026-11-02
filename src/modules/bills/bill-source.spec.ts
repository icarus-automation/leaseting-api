import { InternalServerErrorException, UnprocessableEntityException } from '@nestjs/common';

import {
  billSourceOf,
  billSourceUnit,
  billSourceUnitSelect,
  billSourceUnitWhere,
  leaseBillSource,
  leaseSourceId,
} from './bill-source';

describe('bill source', () => {
  it("raises a lease's bill for the lease's own resident", () => {
    expect(leaseBillSource({ id: 'lease-1', residentId: 'resident-1' })).toEqual({
      residentId: 'resident-1',
      leaseId: 'lease-1',
      ownershipId: null,
    });
  });

  it('lets a late fee copy the resident and source of the bill it follows', () => {
    const rent = {
      id: 'bill-1',
      residentId: 'resident-1',
      leaseId: 'lease-1',
      ownershipId: null,
      amount: 5000,
    };

    expect(billSourceOf(rent)).toEqual({ residentId: 'resident-1', leaseId: 'lease-1', ownershipId: null });
  });

  it("reads and filters a bill's unit through its lease or its ownership", () => {
    expect(billSourceUnitSelect({ propertyId: true })).toEqual({
      lease: { select: { unit: { select: { propertyId: true } } } },
      ownership: { select: { unit: { select: { propertyId: true } } } },
    });
    expect(billSourceUnitWhere({ propertyId: 'property-1' })).toEqual({
      OR: [
        { lease: { unit: { propertyId: 'property-1' } } },
        { ownership: { unit: { propertyId: 'property-1' } } },
      ],
    });
    expect(
      billSourceUnit({ lease: { unit: { propertyId: 'property-1' } }, ownership: null }),
    ).toEqual({ propertyId: 'property-1' });
    expect(
      billSourceUnit({ lease: null, ownership: { unit: { propertyId: 'property-2' } } }),
    ).toEqual({ propertyId: 'property-2' });
  });

  it('fails loudly for a bill without a source instead of guessing its property', () => {
    expect(() => billSourceUnit({ lease: null, ownership: null })).toThrow(InternalServerErrorException);
  });

  it('names the lease for lease-bound features, and refuses a bill without one', () => {
    expect(leaseSourceId({ leaseId: 'lease-1' })).toBe('lease-1');
    expect(() => leaseSourceId({ leaseId: null })).toThrow(UnprocessableEntityException);
  });
});
