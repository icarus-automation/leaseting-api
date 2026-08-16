import { ConflictException, NotFoundException } from '@nestjs/common';

import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { UnitsService } from './units.service';

describe('UnitsService', () => {
  const client = {
    floor: { findFirst: jest.fn() },
    unit: { create: jest.fn(), findFirst: jest.fn(), update: jest.fn() },
    lease: { findFirst: jest.fn() },
  };

  const service = new UnitsService({ client, organizationId: 'org-1' } as unknown as TenantPrismaService);

  const baseUnit = {
    id: 'unit-1',
    unitNo: '103',
    monthlyRent: null,
    mapCoordinates: null,
    notes: null,
    floorId: 'floor-1',
    propertyId: 'prop-1',
    organizationId: 'org-1',
    isArchived: false,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  beforeEach(() => jest.clearAllMocks());

  describe('getUnit', () => {
    it('returns a vacant panel payload when no lease is active', async () => {
      client.unit.findFirst.mockResolvedValue({ ...baseUnit, leases: [] });

      const unit = await service.getUnit('unit-1');

      expect(unit).toMatchObject({ status: 'VACANT', hasOverdueBills: false, activeLease: null });
    });

    it('flags overdue bills on the active lease', async () => {
      client.unit.findFirst.mockResolvedValue({
        ...baseUnit,
        leases: [
          {
            id: 'lease-1',
            startDate: new Date(),
            endDate: new Date(),
            monthlyRent: 3900,
            dueDay: 5,
            tenant: { id: 't1', firstName: 'Mark', lastName: 'Bello', email: null, contactNo: '0994' },
            bills: [{ id: 'b1', type: 'RENT', amount: 3900, dueDate: new Date('2000-01-01') }],
          },
        ],
      });

      const unit = await service.getUnit('unit-1');

      expect(unit.status).toBe('OCCUPIED');
      expect(unit.hasOverdueBills).toBe(true);
      expect(unit.activeLease?.outstandingBills).toHaveLength(1);
    });
  });

  describe('createUnit', () => {
    it('throws NotFound when the floor does not exist', async () => {
      client.floor.findFirst.mockResolvedValue(null);

      await expect(service.createUnit('missing', { unitNo: '101' })).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('archiveUnit', () => {
    it('rejects when the unit has an active lease', async () => {
      client.unit.findFirst.mockResolvedValue(baseUnit);
      client.lease.findFirst.mockResolvedValue({ id: 'lease-1' });

      await expect(service.archiveUnit('unit-1')).rejects.toBeInstanceOf(ConflictException);
      expect(client.unit.update).not.toHaveBeenCalled();
    });
  });
});
