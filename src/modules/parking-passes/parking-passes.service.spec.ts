import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AuditAction, AuditTargetType, PaymentMethod, Prisma } from '@prisma/client';
import { Reflector } from '@nestjs/core';

import { ALLOWED_AUDIENCES_KEY } from '../../core/auth/allow-audience.decorator';
import { readRouteAccess } from '../../core/auth/permission.guard';
import { limitedTo, propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';
import { collectRoutes } from '../../core/auth/route-inventory';
import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { AuditEventsService } from '../audit-events/audit-events.service';
import { destinationResponse, paymentDestinationsServiceFor } from '../payment-destinations/payment-destinations.fixture';
import { PAYMENT_METHOD_ERRORS } from '../payment-destinations/payment-method.rules';
import { FilterParkingPassesDTO } from './dto/filter-parking-passes.dto';
import { CheckParkingPassCardDTO, LinkParkingPassCardDTO } from './dto/parking-pass-card.dto';
import { RenewParkingPassDTO } from './dto/renew-parking-pass.dto';
import { SellParkingPassDTO } from './dto/sell-parking-pass.dto';
import { ParkingPassPaymentsController, ParkingPassPricesController, ParkingPassesController } from './parking-passes.controller';
import { ParkingPassesService, PassActor } from './parking-passes.service';

const db = {
  $executeRaw: jest.fn(),
  parkingPass: {
    findFirst: jest.fn(),
    findMany: jest.fn(),
    count: jest.fn(),
    findUniqueOrThrow: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
  },
  bill: {
    findMany: jest.fn(),
    findFirst: jest.fn(),
    createMany: jest.fn(),
    updateMany: jest.fn(),
  },
  parkingPassPrice: { findUnique: jest.fn(), findMany: jest.fn(), deleteMany: jest.fn(), createMany: jest.fn() },
  parkingPassSettings: { findUnique: jest.fn(), upsert: jest.fn() },
  parkingPassPayment: { findFirst: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn() },
  parkingPassRefund: { create: jest.fn() },
  parkingShift: { findFirst: jest.fn() },
  property: { findFirst: jest.fn(), findMany: jest.fn() },
  vehicleType: { findMany: jest.fn(), findFirst: jest.fn() },
  lease: { findFirst: jest.fn() },
  unitOwnership: { findFirst: jest.fn() },
};

jest.mock('../../core/database/tenant-context', () => ({
  runInTenantTransaction: (_prisma: unknown, _org: unknown, fn: (tx: typeof db) => unknown) => fn(db),
  readTogether: (_prisma: unknown, _org: unknown, reads: (client: typeof db) => Promise<unknown>[]) => Promise.all(reads(db)),
}));

const today = new Date('2026-02-10T00:00:00.000Z');
const paidUntil = new Date('2026-02-28T00:00:00.000Z');
const propertyId = 'prop-a';
const otherPropertyId = 'prop-b';
const carId = '11111111-1111-4111-8111-111111111111';

const admin: PassActor = {
  id: 'user-1',
  name: 'Ada Admin',
  email: 'ada@example.com',
  audience: 'staff',
  permissions: ['parking_passes:sell', 'parking_passes:administer', 'parking:view'],
};

const member: PassActor = {
  id: 'user-2',
  name: 'Member',
  email: 'member@example.com',
  audience: 'staff',
  permissions: ['parking:view'],
};

/** A custom role that sells passes and holds nothing else: no parking:view, properties:view, or payments:view. */
const seller: PassActor = {
  id: 'user-4',
  name: 'Counter Seller',
  email: 'seller@example.com',
  audience: 'staff',
  permissions: ['parking_passes:sell'],
};

const attendant: PassActor = {
  id: 'user-3',
  name: 'Gate',
  email: 'gate@example.com',
  audience: 'parking',
  permissions: [],
};

function asUnknownArray(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error('expected an array');
  return value as unknown[];
}

function callArg(mock: { mock: { calls: unknown } }, callIndex: number, argIndex = 0): unknown {
  const calls = asUnknownArray(mock.mock.calls);
  const call = asUnknownArray(calls.at(callIndex));
  return call[argIndex];
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('expected an object');
  return value as Record<string, unknown>;
}

function passRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'pass-1',
    plateDisplay: 'ABC-123',
    plateKey: 'ABC123',
    holderName: 'Ada',
    holderContact: null,
    propertyId,
    vehicleTypeId: carId,
    leaseId: null,
    ownershipId: null,
    lease: null,
    ownership: null,
    autoRenew: false,
    paidUntil,
    endedAt: null,
    endReason: null,
    cardUid: null,
    property: { id: propertyId, name: 'Brickstone', parkingPassSettings: { graceDays: 0 } },
    vehicleType: { id: carId, name: 'Car' },
    payments: [],
    bills: [],
    ...overrides,
  };
}

describe('ParkingPassesService', () => {
  const effectiveDestinations = jest.fn();
  const audit = { record: jest.fn() };
  const service = new ParkingPassesService(
    {} as PrismaService,
    { client: db, organizationId: 'org-1' } as unknown as TenantPrismaService,
    propertyScopeServiceFor(),
    paymentDestinationsServiceFor(effectiveDestinations),
    audit as unknown as AuditEventsService,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    db.property.findFirst.mockResolvedValue({ id: propertyId });
    effectiveDestinations.mockResolvedValue([destinationResponse({ id: 'dest-1', displayName: 'GCash Main' })]);
    // These passes are unlinked, so billing finds no bills to keep or raise.
    db.parkingPass.findUniqueOrThrow.mockResolvedValue(passRow());
    db.bill.findMany.mockResolvedValue([]);
    db.parkingPassPayment.findMany.mockResolvedValue([]);
  });

  describe('getParkingPassPage', () => {
    const paidMonth = (month: number, overrides: Record<string, unknown> = {}) => ({
      id: `payment-${month}`,
      amount: new Prisma.Decimal('1500'),
      periodStart: new Date(Date.UTC(2026, month - 1, 29)),
      periodEnd: new Date(Date.UTC(2026, month, 28)),
      anchorDay: 28,
      billId: null,
      paidAt: new Date(Date.UTC(2026, month - 1, 29)),
      refunds: [],
      ...overrides,
    });
    const page = (query: Partial<FilterParkingPassesDTO> = {}, number = 1) =>
      service.getParkingPassPage(Object.assign(new FilterParkingPassesDTO(), query), number, today);

    beforeEach(() => {
      db.parkingPass.count.mockResolvedValue(120);
      db.parkingPass.findMany.mockResolvedValue([passRow()]);
    });

    it('reads only the page asked for, in an order that never repeats a pass', async () => {
      const { meta } = await page({ plate: 'abc-123' }, 3);

      const args = asRecord(callArg(db.parkingPass.findMany, 0));
      expect(args).toMatchObject({ where: { plateKey: 'ABC123' }, skip: 100, take: 50 });
      expect(asUnknownArray(args.orderBy).at(-1)).toEqual({ id: 'asc' });
      expect(db.parkingPass.count).toHaveBeenCalledWith({ where: { plateKey: 'ABC123' } });
      expect(meta).toEqual({ total: 120, page: 3, limit: 50, lastPage: 3 });
    });

    it('sums the payments up instead of sending them', async () => {
      const refunded = { refunds: [{ amount: new Prisma.Decimal('1500') }] };
      db.parkingPass.findMany.mockResolvedValue([
        passRow({ payments: [paidMonth(1), paidMonth(2, { ...refunded, amount: new Prisma.Decimal('1500'), anchorDay: 31 })] }),
        passRow({ id: 'pass-2', payments: [paidMonth(1, refunded)] }),
        passRow({ id: 'pass-3' }),
      ]);

      const { data } = await page();
      expect(data.map(({ latestPayment, anchorDay, hasUnrefundedPayment }) => [latestPayment, anchorDay, hasUnrefundedPayment])).toEqual([
        [{ amount: '1500.00', paidAt: new Date('2026-03-01T00:00:00.000Z') }, 31, true],
        [{ amount: '1500.00', paidAt: new Date('2026-01-29T00:00:00.000Z') }, 28, false],
        [null, null, false],
      ]);
      expect(data[0]).not.toHaveProperty('payments');
    });

    it('flags the same bills for review as the full list', async () => {
      const bill = {
        id: 'bill-1',
        amount: new Prisma.Decimal('1500'),
        dueDate: new Date('2026-01-29T00:00:00.000Z'),
        billingPeriod: new Date('2026-01-29T00:00:00.000Z'),
        payments: [{ amount: new Prisma.Decimal('500'), voidedAt: null }],
        _count: { submissions: 0 },
      };
      db.parkingPass.findMany.mockResolvedValue([passRow({ leaseId: 'lease-1', payments: [paidMonth(1)], bills: [bill] })]);

      const [listed] = (await page()).data;
      const [full] = await service.getParkingPasses(new FilterParkingPassesDTO(), today);
      expect(listed.openBills).toEqual([expect.objectContaining({ reviewReason: 'month-covered', balance: '1000.00' })]);
      expect(listed.openBills).toEqual(full.openBills);
      expect(full.payments).toHaveLength(1);
    });

    it.each([
      [{ page: '2' }, 0],
      [{ page: '2', limit: '50' }, 0],
      [{}, 0],
      [{ page: '0' }, 1],
      [{ page: '1', limit: '51' }, 1],
    ])('validates %p with %d errors', async (query, errors) => {
      expect(await validate(plainToInstance(FilterParkingPassesDTO, query))).toHaveLength(errors);
    });
  });

  describe('checkParkingPass', () => {
    it('uses the plate match key for typed variants and stays on the named property', async () => {
      db.parkingPass.findFirst.mockResolvedValue({
        id: 'pass-1',
        holderName: 'Ada',
        paidUntil,
        property: { parkingPassSettings: { graceDays: 0 } },
      });

      const dashed = await service.checkParkingPass(admin, propertyId, 'ABc-123', today);
      const spaced = await service.checkParkingPass(admin, propertyId, 'ABC 123', today);

      expect(dashed).toMatchObject({ plateKey: 'ABC123', reason: 'valid', valid: true, passId: 'pass-1', paidUntil: '2026-02-28' });
      expect(spaced.reason).toBe('valid');
      expect(db.parkingPass.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { propertyId, plateKey: 'ABC123', endedAt: null },
        }),
      );

      db.parkingPass.findFirst.mockResolvedValue(null);
      const elsewhere = await service.checkParkingPass(admin, otherPropertyId, 'ABC 123', today);
      expect(elsewhere).toMatchObject({ reason: 'none', valid: false, passId: null, holderName: null, paidUntil: null });
      expect(db.parkingPass.findFirst).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: { propertyId: otherPropertyId, plateKey: 'ABC123', endedAt: null },
        }),
      );
    });

    it('reports lapsed after paidUntil and still valid through grace', async () => {
      db.parkingPass.findFirst.mockResolvedValue({
        id: 'pass-1',
        holderName: 'Ada',
        paidUntil,
        property: { parkingPassSettings: { graceDays: 0 } },
      });
      const lapsed = await service.checkParkingPass(admin, propertyId, 'ABC123', new Date('2026-03-01T00:00:00.000Z'));
      expect(lapsed.reason).toBe('lapsed');

      db.parkingPass.findFirst.mockResolvedValue({
        id: 'pass-1',
        holderName: 'Ada',
        paidUntil,
        property: { parkingPassSettings: { graceDays: 1 } },
      });
      const graced = await service.checkParkingPass(admin, propertyId, 'ABC123', new Date('2026-03-01T00:00:00.000Z'));
      expect(graced.reason).toBe('valid');
    });
  });

  describe('checkParkingPassCard', () => {
    const cardUid = '490FA779';
    const afterPaidUntil = new Date('2026-03-01T00:00:00.000Z');

    beforeEach(() => db.parkingPass.findFirst.mockResolvedValue(passRow({ cardUid })));

    it('answers a valid card with its pass and the plate to enter', async () => {
      await expect(service.checkParkingPassCard(attendant, propertyId, cardUid, today)).resolves.toEqual({
        cardUid,
        reason: 'valid',
        valid: true,
        passId: 'pass-1',
        plateDisplay: 'ABC-123',
        holderName: 'Ada',
        paidUntil: '2026-02-28',
      });
      expect(db.parkingPass.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { propertyId, cardUid, endedAt: null } }),
      );
    });

    it('answers a lapsed pass with the same details, and stays valid through grace', async () => {
      await expect(
        service.checkParkingPassCard(attendant, propertyId, cardUid, afterPaidUntil),
      ).resolves.toMatchObject({ reason: 'lapsed', valid: false, passId: 'pass-1', plateDisplay: 'ABC-123' });

      db.parkingPass.findFirst.mockResolvedValue(
        passRow({ cardUid, property: { parkingPassSettings: { graceDays: 1 } } }),
      );
      await expect(
        service.checkParkingPassCard(attendant, propertyId, cardUid, afterPaidUntil),
      ).resolves.toMatchObject({ reason: 'valid', valid: true });
    });

    it('answers an unknown card with none, not a 404', async () => {
      db.parkingPass.findFirst.mockResolvedValue(null);

      await expect(service.checkParkingPassCard(attendant, propertyId, cardUid, today)).resolves.toEqual({
        cardUid,
        reason: 'none',
        valid: false,
        passId: null,
        plateDisplay: null,
        holderName: null,
        paidUntil: null,
      });
    });

    it('refuses a property outside the attendant, and staff who may not see passes', async () => {
      const limited = new ParkingPassesService(
        {} as PrismaService,
        { client: db, organizationId: 'org-1' } as unknown as TenantPrismaService,
        propertyScopeServiceFor(limitedTo(otherPropertyId)),
        paymentDestinationsServiceFor(effectiveDestinations),
        audit as unknown as AuditEventsService,
      );

      await expect(limited.checkParkingPassCard(attendant, propertyId, cardUid, today)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      await expect(
        service.checkParkingPassCard({ ...member, permissions: [] }, propertyId, cardUid, today),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(db.parkingPass.findFirst).not.toHaveBeenCalled();
    });

    it('takes a card UID as 8 uppercase hex characters only', async () => {
      const errorsFor = (value: unknown) => validate(plainToInstance(LinkParkingPassCardDTO, { cardUid: value }));

      await expect(errorsFor(cardUid)).resolves.toEqual([]);
      for (const bad of ['490fa779', '49:0F:A7:79', '490FA77', '490FA7790', '490FA77G', '', undefined]) {
        await expect(errorsFor(bad)).resolves.toHaveLength(1);
      }
      await expect(
        validate(plainToInstance(CheckParkingPassCardDTO, { cardUid, propertyId: carId })),
      ).resolves.toEqual([]);
    });
  });

  describe('cards', () => {
    const cardUid = '490FA779';
    const passWithCard = (current: string | null) => {
      db.parkingPass.findFirst.mockResolvedValue(passRow({ cardUid: current }));
      db.parkingPass.findUniqueOrThrow.mockResolvedValue(passRow({ cardUid: current }));
    };

    it('links a card to a pass and audits it', async () => {
      passWithCard(null);

      await expect(service.linkParkingPassCard(attendant, 'pass-1', { cardUid })).resolves.toEqual({
        passId: 'pass-1',
        cardUid,
      });
      expect(db.parkingPass.update).toHaveBeenCalledWith({ where: { id: 'pass-1' }, data: { cardUid } });
      expect(asRecord(callArg(audit.record, 0, 1))).toMatchObject({
        action: AuditAction.PARKING_PASS_CARD_LINKED,
        actor: { id: attendant.id },
        target: { type: AuditTargetType.PARKING_PASS, id: 'pass-1', label: 'ABC-123' },
        before: { cardUid: null },
        after: { cardUid },
      });
    });

    it('replaces the card the pass had', async () => {
      passWithCard('DEADBEEF');

      await service.linkParkingPassCard(admin, 'pass-1', { cardUid });

      expect(db.parkingPass.update).toHaveBeenCalledWith({ where: { id: 'pass-1' }, data: { cardUid } });
      expect(asRecord(callArg(audit.record, 0, 1))).toMatchObject({
        before: { cardUid: 'DEADBEEF' },
        after: { cardUid },
      });
    });

    it('answers the card a pass already has without writing anything', async () => {
      passWithCard(cardUid);

      await expect(service.linkParkingPassCard(admin, 'pass-1', { cardUid })).resolves.toEqual({
        passId: 'pass-1',
        cardUid,
      });
      expect(db.parkingPass.update).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
    });

    it('refuses a card that is on another pass', async () => {
      passWithCard(null);
      db.parkingPass.update.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('taken', { code: 'P2002', clientVersion: 'test' }),
      );

      const link = service.linkParkingPassCard(admin, 'pass-1', { cardUid });
      await expect(link).rejects.toBeInstanceOf(ConflictException);
      await expect(link).rejects.toThrow('This card is already on another pass.');
      expect(audit.record).not.toHaveBeenCalled();
    });

    it('refuses an ended pass, a missing pass, and a pass outside the caller properties', async () => {
      db.parkingPass.findFirst.mockResolvedValue(passRow());
      db.parkingPass.findUniqueOrThrow.mockResolvedValue(passRow({ endedAt: today }));
      await expect(service.linkParkingPassCard(admin, 'pass-1', { cardUid })).rejects.toBeInstanceOf(ConflictException);

      db.parkingPass.findFirst.mockResolvedValue(null);
      await expect(service.linkParkingPassCard(admin, 'pass-9', { cardUid })).rejects.toBeInstanceOf(NotFoundException);

      const limited = new ParkingPassesService(
        {} as PrismaService,
        { client: db, organizationId: 'org-1' } as unknown as TenantPrismaService,
        propertyScopeServiceFor(limitedTo(otherPropertyId)),
        paymentDestinationsServiceFor(effectiveDestinations),
        audit as unknown as AuditEventsService,
      );
      db.parkingPass.findFirst.mockResolvedValue(passRow());
      await expect(limited.linkParkingPassCard(admin, 'pass-1', { cardUid })).rejects.toBeInstanceOf(ForbiddenException);
      await expect(limited.unlinkParkingPassCard(admin, 'pass-1')).rejects.toBeInstanceOf(ForbiddenException);
      expect(db.parkingPass.update).not.toHaveBeenCalled();
    });

    it('unlinks a card, audits it, and leaves a pass without one alone', async () => {
      passWithCard(cardUid);
      db.parkingPass.update.mockResolvedValueOnce(passRow());

      await expect(service.unlinkParkingPassCard(admin, 'pass-1', today)).resolves.toMatchObject({ cardUid: null });
      expect(db.parkingPass.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'pass-1' }, data: { cardUid: null } }),
      );
      expect(asRecord(callArg(audit.record, 0, 1))).toMatchObject({
        action: AuditAction.PARKING_PASS_CARD_UNLINKED,
        before: { cardUid },
        after: { cardUid: null },
      });

      jest.clearAllMocks();
      passWithCard(null);
      await expect(service.unlinkParkingPassCard(admin, 'pass-1', today)).resolves.toMatchObject({ cardUid: null });
      expect(db.parkingPass.update).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
    });

    it('frees the card when its pass ends', async () => {
      passWithCard(cardUid);

      await service.endParkingPass(admin, 'pass-1', { reason: 'Sold the car' }, today);

      expect(db.parkingPass.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ cardUid: null }) as object }),
      );
      expect(asRecord(callArg(audit.record, -1, 1))).toMatchObject({
        action: AuditAction.PARKING_PASS_ENDED,
        before: { endedAt: null, cardUid },
      });
    });

    it('shows the linked card on the pass', async () => {
      passWithCard(cardUid);

      await expect(service.getParkingPass('pass-1', today)).resolves.toMatchObject({ cardUid });
    });
  });

  describe('sell and renew', () => {
    const price = { amount: new Prisma.Decimal('1500.00') };

    beforeEach(() => {
      db.parkingPassPrice.findUnique.mockResolvedValue(price);
      db.parkingPass.findFirst.mockResolvedValue(null);
      db.vehicleType.findFirst.mockResolvedValue({ name: 'Car', isArchived: false });
    });

    it('refuses a new pass for an archived vehicle type before taking any payment', async () => {
      db.vehicleType.findFirst.mockResolvedValue({ name: 'Truck', isArchived: true });

      await expect(
        service.sellParkingPass(admin, { propertyId, vehicleTypeId: carId, plate: 'TRK-1', holderName: 'Ada' }, today),
      ).rejects.toThrow('Truck is archived, so it has no monthly pass. Restore it in Vehicle types first.');
      expect(db.parkingPassPrice.findUnique).not.toHaveBeenCalled();
      expect(db.parkingPass.create).not.toHaveBeenCalled();
    });

    it('lists and rewrites monthly prices of live vehicle types only, so an archived type keeps its price', async () => {
      db.parkingPassSettings.findUnique.mockResolvedValue({ graceDays: 0 });
      db.parkingPassPrice.findMany.mockResolvedValue([]);
      db.parkingPassSettings.upsert.mockResolvedValue({});
      db.parkingPassPrice.deleteMany.mockResolvedValue({ count: 1 });
      db.parkingPassPrice.createMany.mockResolvedValue({ count: 1 });
      db.vehicleType.findMany.mockResolvedValue([{ id: carId, name: 'Car', isArchived: false }]);

      await service.replaceParkingPassPrices(propertyId, { graceDays: 0, prices: [{ vehicleTypeId: carId, amount: 1800 }] });

      const liveOnly = { propertyId, vehicleType: { isArchived: false } };
      expect(db.parkingPassPrice.deleteMany).toHaveBeenCalledWith({ where: liveOnly });
      expect(db.parkingPassPrice.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: liveOnly }));
    });

    it('refuses to price an archived vehicle type and changes nothing', async () => {
      db.vehicleType.findMany.mockResolvedValue([{ id: carId, name: 'Truck', isArchived: true }]);

      await expect(
        service.replaceParkingPassPrices(propertyId, { graceDays: 0, prices: [{ vehicleTypeId: carId, amount: 900 }] }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(db.parkingPassPrice.deleteMany).not.toHaveBeenCalled();
    });

    it('rejects a vehicle type with no price and a second open pass', async () => {
      db.parkingPassPrice.findUnique.mockResolvedValue(null);
      await expect(
        service.sellParkingPass(admin, { propertyId, vehicleTypeId: carId, plate: 'ABC-123', holderName: 'Ada' }, today),
      ).rejects.toBeInstanceOf(BadRequestException);

      db.parkingPassPrice.findUnique.mockResolvedValue(price);
      db.parkingPass.findFirst.mockResolvedValue({ id: 'pass-1' });
      await expect(
        service.sellParkingPass(admin, { propertyId, vehicleTypeId: carId, plate: 'ABC 123', holderName: 'Ada' }, today),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(db.parkingPass.create).not.toHaveBeenCalled();
    });

    it('copies the current price onto the payment and keeps that amount when the price changes', async () => {
      db.parkingPass.create.mockImplementation(({ data }: { data: { paidUntil: Date; payments: { create: { amount: Prisma.Decimal } } } }) => {
        const created = passRow({
          paidUntil: data.paidUntil,
          payments: [
            {
              id: 'pay-1',
              amount: data.payments.create.amount,
              periodStart: new Date('2026-02-10T00:00:00.000Z'),
              periodEnd: new Date('2026-03-10T00:00:00.000Z'),
              method: PaymentMethod.CASH,
              destinationId: null,
              destinationName: null,
              checkNumber: null,
              checkBank: null,
              checkDate: null,
              takenById: admin.id,
              shiftId: null,
              billId: null,
              anchorDay: 10,
              paidAt: today,
              createdAt: today,
              refunds: [],
            },
          ],
        });
        db.parkingPass.findUniqueOrThrow.mockResolvedValue(created);
        return created;
      });

      const sold = await service.sellParkingPass(
        admin,
        { propertyId, vehicleTypeId: carId, plate: 'ABC-123', holderName: 'Ada' },
        today,
      );
      expect(sold.payments[0].amount).toBe('1500.00');
      expect(sold.paidUntil).toBe('2026-03-10');

      db.parkingPassPrice.deleteMany.mockResolvedValue({ count: 1 });
      db.parkingPassPrice.createMany.mockResolvedValue({ count: 1 });
      db.parkingPassSettings.upsert.mockResolvedValue({});
      db.vehicleType.findMany.mockResolvedValue([{ id: carId }]);
      db.parkingPassPrice.findMany.mockResolvedValue([
        { vehicleTypeId: carId, amount: new Prisma.Decimal('2000.00'), vehicleType: { name: 'Car' } },
      ]);
      db.parkingPassSettings.findUnique.mockResolvedValue({ graceDays: 0 });

      await service.replaceParkingPassPrices(propertyId, { graceDays: 0, prices: [{ vehicleTypeId: carId, amount: 2000 }] });

      expect(db.parkingPassPayment.update).not.toHaveBeenCalled();
      expect(db.parkingPass.update).not.toHaveBeenCalled();
      expect(sold.payments[0].amount).toBe('1500.00');
    });

    it('extends a pass that still covers today and starts over after it lapses', async () => {
      db.parkingPass.findFirst.mockResolvedValue(passRow());
      db.parkingPassPayment.create.mockResolvedValue({ id: 'pay-2' });
      db.parkingPass.update.mockImplementation(({ data }: { data: { paidUntil: Date } }) => {
        const updated = passRow({ paidUntil: data.paidUntil, payments: [] });
        db.parkingPass.findUniqueOrThrow.mockResolvedValue(updated);
        return updated;
      });

      const extended = await service.renewParkingPass(admin, 'pass-1', {}, today);
      expect(extended.paidUntil).toBe('2026-03-28');
      expect(asRecord(callArg(db.parkingPassPayment.create, 0))).toMatchObject({
        data: {
          amount: price.amount,
          periodStart: new Date('2026-03-01T00:00:00.000Z'),
          periodEnd: new Date('2026-03-28T00:00:00.000Z'),
        },
      });

      // The renewal reads the paid-through date again under the pass lock.
      db.parkingPass.findUniqueOrThrow.mockResolvedValue(passRow());
      const lapsedOn = new Date('2026-03-10T00:00:00.000Z');
      await service.renewParkingPass(admin, 'pass-1', {}, lapsedOn);
      expect(asRecord(callArg(db.parkingPassPayment.create, 1))).toMatchObject({
        data: {
          periodStart: lapsedOn,
          periodEnd: new Date('2026-04-10T00:00:00.000Z'),
        },
      });
    });

    it('ends the renewed month on the anchor day of the latest paid month', async () => {
      db.parkingPass.findFirst.mockResolvedValue(passRow());
      db.parkingPassPayment.findFirst.mockResolvedValueOnce({ anchorDay: 31 });
      db.parkingPassPayment.create.mockResolvedValue({ id: 'pay-2' });
      db.parkingPass.update.mockResolvedValue(passRow());

      await service.renewParkingPass(admin, 'pass-1', {}, today);

      expect(asRecord(callArg(db.parkingPassPayment.findFirst, 0))).toMatchObject({
        where: { passId: 'pass-1' },
        orderBy: [{ periodEnd: 'desc' }, { createdAt: 'desc' }],
      });
      expect(asRecord(callArg(db.parkingPassPayment.create, 0))).toMatchObject({
        data: {
          periodStart: new Date('2026-03-01T00:00:00.000Z'),
          periodEnd: new Date('2026-03-31T00:00:00.000Z'),
          anchorDay: 31,
        },
      });
    });

    describe('how a month is paid', () => {
      const renewWith = async (body: Record<string, unknown>) => {
        db.parkingPass.findFirst.mockResolvedValue(passRow());
        db.parkingPassPayment.create.mockResolvedValue({ id: 'pay-2' });
        db.parkingPass.update.mockResolvedValue(passRow());
        await service.renewParkingPass(admin, 'pass-1', body, today);
        return (asRecord(callArg(db.parkingPassPayment.create, 0)) as { data: Record<string, unknown> }).data;
      };

      it('records an online renewal with the destination and its name', async () => {
        await expect(renewWith({ method: PaymentMethod.ONLINE, destinationId: 'dest-1' })).resolves.toMatchObject({
          method: PaymentMethod.ONLINE,
          destinationId: 'dest-1',
          destinationName: 'GCash Main',
          checkNumber: null,
        });
        expect(effectiveDestinations).toHaveBeenCalledWith(propertyId);
      });

      it('records a check renewal with its details', async () => {
        await expect(
          renewWith({ method: PaymentMethod.CHECK, checkNumber: '0099', checkBank: 'Metrobank', checkDate: '2026-03-01' }),
        ).resolves.toMatchObject({
          method: PaymentMethod.CHECK,
          destinationId: null,
          checkNumber: '0099',
          checkBank: 'Metrobank',
          checkDate: new Date('2026-03-01'),
        });
      });

      it('reads a request without a method as an older terminal sends it', async () => {
        await expect(renewWith({})).resolves.toMatchObject({ method: PaymentMethod.CASH, destinationId: null });
        db.parkingPassPayment.create.mockClear();
        await expect(renewWith({ destinationId: 'dest-1' })).resolves.toMatchObject({
          method: PaymentMethod.ONLINE,
          destinationId: 'dest-1',
        });
      });

      it('rejects online without a destination, a destination on cash, and one the property does not offer', async () => {
        db.parkingPass.findFirst.mockResolvedValue(passRow());
        await expect(service.renewParkingPass(admin, 'pass-1', { method: PaymentMethod.ONLINE }, today)).rejects.toThrow(
          PAYMENT_METHOD_ERRORS.onlineNeedsDestination,
        );
        await expect(
          service.renewParkingPass(admin, 'pass-1', { method: PaymentMethod.CASH, destinationId: 'dest-1' }, today),
        ).rejects.toThrow(PAYMENT_METHOD_ERRORS.destinationOnlyOnline);
        await expect(
          service.renewParkingPass(admin, 'pass-1', { method: PaymentMethod.ONLINE, destinationId: 'dest-9' }, today),
        ).rejects.toThrow(PAYMENT_METHOD_ERRORS.destinationUnavailable);
        expect(db.parkingPassPayment.create).not.toHaveBeenCalled();
      });
    });

    it('lets an attendant sell on an open shift and refuses a staff member', async () => {
      db.parkingShift.findFirst.mockResolvedValue({
        id: 'shift-1',
        status: 'OPEN',
        attendantId: attendant.id,
        terminal: { propertyId },
      });
      db.parkingPass.create.mockResolvedValue(passRow());

      await service.sellParkingPass(
        attendant,
        { propertyId, vehicleTypeId: carId, plate: 'ABC-123', holderName: 'Ada', shiftId: 'shift-1' },
        today,
      );
      expect(db.parkingPass.create).toHaveBeenCalled();

      await expect(
        service.sellParkingPass(member, { propertyId, vehicleTypeId: carId, plate: 'XYZ-1', holderName: 'Bea' }, today),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    describe('payment dates', () => {
      const yesterday = '2026-02-09';
      const sale = { propertyId, vehicleTypeId: carId, plate: 'ABC-123', holderName: 'Ada' };
      /** The same date rules hold for the start date of a sale and the payment date of a renewal. */
      const attempts = (actor: PassActor, date: string, shiftId?: string) => [
        () => service.sellParkingPass(actor, { ...sale, startDate: date, shiftId }, today),
        () => {
          db.parkingPass.findFirst.mockResolvedValue(passRow());
          return service.renewParkingPass(actor, 'pass-1', { paymentDate: date, shiftId }, today);
        },
      ];
      const expectNothingSaved = () => {
        expect(db.parkingPass.create).not.toHaveBeenCalled();
        expect(db.parkingPassPayment.create).not.toHaveBeenCalled();
      };

      it('refuses a date after today, even from an admin', async () => {
        for (const attempt of attempts(admin, '2026-02-11')) {
          await expect(attempt()).rejects.toThrow(new BadRequestException("The date can't be after today."));
        }
        expectNothingSaved();
      });

      it('refuses an earlier date without parking_passes:administer', async () => {
        for (const attempt of attempts(seller, yesterday)) {
          await expect(attempt()).rejects.toBeInstanceOf(ForbiddenException);
        }
        expectNothingSaved();
      });

      it('refuses any date on a shift payment, also from an attendant who administers passes', async () => {
        const lead: PassActor = { ...attendant, permissions: ['parking_passes:administer'] };
        for (const actor of [admin, attendant, lead]) {
          for (const date of [yesterday, '2026-02-10']) {
            for (const attempt of attempts(actor, date, 'shift-1')) {
              await expect(attempt()).rejects.toThrow('A payment on a shift is dated today. Leave the date out.');
            }
          }
        }
        // Leaving the shift out does not open it either: an attendant always pays into one.
        for (const attempt of attempts(lead, yesterday)) {
          await expect(attempt()).rejects.toThrow('An attendant payment needs the open shift.');
        }
        expectNothingSaved();
      });

      it('lets a seller name today, which stores no date of its own', async () => {
        db.parkingPass.create.mockResolvedValue(passRow());

        await service.sellParkingPass(seller, { ...sale, startDate: '2026-02-10' }, today);

        const { data } = asRecord(callArg(db.parkingPass.create, 0)) as {
          data: { payments: { create: Record<string, unknown> } };
        };
        expect(data.payments.create).toMatchObject({ periodStart: today, paidAt: undefined });
      });

      it('takes a real calendar day only', async () => {
        const errorsFor = async (value: unknown) => {
          const sell = plainToInstance(SellParkingPassDTO, { ...sale, propertyId: carId, startDate: value });
          const renew = plainToInstance(RenewParkingPassDTO, { paymentDate: value });
          return [...(await validate(sell)), ...(await validate(renew))].map((error) => error.property);
        };

        await expect(errorsFor('2026-02-09')).resolves.toEqual([]);
        await expect(errorsFor(undefined)).resolves.toEqual([]);
        for (const bad of ['2026-02-31', '2026-02-09T00:00:00.000Z', 'Feb 9, 2026', '']) {
          await expect(errorsFor(bad)).resolves.toEqual(['startDate', 'paymentDate']);
        }
      });
    });

    it('sells with parking_passes:sell alone, online to a destination the property offers', async () => {
      db.parkingPass.create.mockResolvedValue(passRow());

      await service.sellParkingPass(
        seller,
        { propertyId, vehicleTypeId: carId, plate: 'SEL-1', holderName: 'Cora', method: PaymentMethod.ONLINE, destinationId: 'dest-1' },
        today,
      );

      expect(asRecord(callArg(db.parkingPass.create, 0))).toMatchObject({
        data: { payments: { create: { method: PaymentMethod.ONLINE, destinationId: 'dest-1', takenById: seller.id } } },
      });
    });
  });

  describe('sell lookups', () => {
    it('lists the active properties a pass can be sold at, as id and name only', async () => {
      db.property.findMany.mockResolvedValue([{ id: propertyId, name: 'Brickstone' }]);

      await expect(service.getSellProperties()).resolves.toEqual([{ id: propertyId, name: 'Brickstone' }]);
      expect(db.property.findMany).toHaveBeenCalledWith({
        where: { isArchived: false },
        orderBy: { name: 'asc' },
        select: { id: true, name: true },
      });
    });

    it('keeps a seller with property limits to their own properties', async () => {
      const limited = new ParkingPassesService(
        {} as PrismaService,
        { client: db, organizationId: 'org-1' } as unknown as TenantPrismaService,
        propertyScopeServiceFor(limitedTo(propertyId)),
        paymentDestinationsServiceFor(effectiveDestinations),
        audit as unknown as AuditEventsService,
      );
      db.property.findMany.mockResolvedValue([]);

      await limited.getSellProperties();

      expect(db.property.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: limitedTo(propertyId).propertyWhere({ isArchived: false }) }),
      );
    });
  });

  describe('admin changes', () => {
    it('audits a plate change and a refund, and refuses a refund past the payment', async () => {
      db.parkingPass.findFirst.mockResolvedValueOnce(passRow()).mockResolvedValueOnce(null);
      db.parkingPass.update.mockResolvedValue(passRow({ plateDisplay: 'ZZZ-9', plateKey: 'ZZZ9' }));

      await service.changeParkingPassPlate(admin, 'pass-1', { plate: 'ZZZ-9' }, today);
      expect(asRecord(callArg(audit.record, 0, 1))).toMatchObject({
        action: AuditAction.PARKING_PASS_PLATE_CHANGED,
        target: { type: AuditTargetType.PARKING_PASS, id: 'pass-1' },
        before: { plateDisplay: 'ABC-123', plateKey: 'ABC123' },
        after: { plateDisplay: 'ZZZ-9', plateKey: 'ZZZ9' },
      });

      db.parkingPassPayment.findFirst.mockResolvedValue({
        id: 'pay-1',
        amount: new Prisma.Decimal('1500.00'),
        periodStart: today,
        periodEnd: paidUntil,
        method: PaymentMethod.CASH,
        destinationId: null,
        destinationName: null,
        checkNumber: null,
        checkBank: null,
        checkDate: null,
        takenById: admin.id,
        shiftId: null,
        billId: null,
        createdAt: today,
        refunds: [{ amount: new Prisma.Decimal('1000.00') }],
        pass: { id: 'pass-1', propertyId, plateDisplay: 'ABC-123' },
      });
      await expect(
        service.refundParkingPassPayment(admin, 'pay-1', { amount: 600, reason: 'Too much' }),
      ).rejects.toBeInstanceOf(BadRequestException);

      db.parkingPassRefund.create.mockResolvedValue({
        id: 'refund-1',
        amount: new Prisma.Decimal('500.00'),
        reason: 'Overcharge',
        refundedById: admin.id,
        createdAt: today,
      });
      await service.refundParkingPassPayment(admin, 'pay-1', { amount: 500, reason: 'Overcharge' });
      expect(asRecord(callArg(audit.record, -1, 1))).toMatchObject({
        action: AuditAction.PARKING_PASS_REFUNDED,
        target: { type: AuditTargetType.PARKING_PASS_PAYMENT, id: 'pay-1' },
      });

      db.parkingPass.findFirst.mockResolvedValue(passRow());
      db.parkingPass.update.mockResolvedValue(passRow({ endedAt: today, endReason: 'Sold the car' }));
      await service.endParkingPass(admin, 'pass-1', { reason: 'Sold the car' }, today);
      expect(asRecord(callArg(audit.record, -1, 1))).toMatchObject({
        action: AuditAction.PARKING_PASS_ENDED,
        target: { type: AuditTargetType.PARKING_PASS, id: 'pass-1' },
        after: { endReason: 'Sold the car' },
      });
    });
  });
});

describe('parking pass routes', () => {
  const reflector = new Reflector();

  it('keeps plate change, end, and refund on the administer permission', () => {
    const routes = collectRoutes([ParkingPassesController, ParkingPassPaymentsController]);
    const access = (key: string) => {
      const route = routes.find((item) => item.key === key);
      if (!route) throw new Error(key);
      return readRouteAccess(reflector, route.handler, route.controller);
    };

    expect(access('PATCH /parking-passes/:id/plate')).toEqual({
      kind: 'permission',
      permissions: ['parking_passes:administer'],
    });
    expect(access('POST /parking-passes/:id/end')).toEqual({
      kind: 'permission',
      permissions: ['parking_passes:administer'],
    });
    expect(access('POST /parking-pass-payments/:id/refunds')).toEqual({
      kind: 'permission',
      permissions: ['parking_passes:administer'],
    });
  });

  it('keeps card link and unlink on the administer permission, and lets the terminal link only', () => {
    const routes = collectRoutes([ParkingPassesController]);
    const find = (key: string) => {
      const route = routes.find((item) => item.key === key);
      if (!route) throw new Error(key);
      return route;
    };
    const administer = { kind: 'permission', permissions: ['parking_passes:administer'] };
    const audiences = (key: string) => reflector.get<string[] | undefined>(ALLOWED_AUDIENCES_KEY, find(key).handler);

    for (const key of ['PUT /parking-passes/:id/card', 'DELETE /parking-passes/:id/card']) {
      const route = find(key);
      expect(readRouteAccess(reflector, route.handler, route.controller)).toEqual(administer);
    }
    expect(audiences('PUT /parking-passes/:id/card')).toEqual(['parking']);
    expect(audiences('DELETE /parking-passes/:id/card')).toBeUndefined();
  });

  it('opens the sell lookups and pass prices to parking_passes:sell', () => {
    const routes = collectRoutes([ParkingPassesController, ParkingPassPricesController]);
    const access = (key: string) => {
      const route = routes.find((item) => item.key === key);
      if (!route) throw new Error(key);
      return readRouteAccess(reflector, route.handler, route.controller);
    };
    const sell = { kind: 'permission', permissions: ['parking_passes:sell'] };

    expect(access('GET /parking-passes/sell-properties')).toEqual(sell);
    expect(access('GET /parking-passes/sell-destinations')).toEqual(sell);
    expect(access('GET /properties/:propertyId/parking-pass-prices')).toEqual({
      kind: 'permission',
      permissions: ['parking:view', 'parking_passes:sell'],
    });
    expect(access('PUT /properties/:propertyId/parking-pass-prices')).toEqual({
      kind: 'permission',
      permissions: ['parking_rates:manage'],
    });
  });

  it('keeps auto-renew and billing by hand on the administer permission', () => {
    const routes = collectRoutes([ParkingPassesController]);
    const access = (key: string) => {
      const route = routes.find((item) => item.key === key);
      if (!route) throw new Error(key);
      return readRouteAccess(reflector, route.handler, route.controller);
    };

    expect(access('PATCH /parking-passes/:id/auto-renew')).toEqual({
      kind: 'permission',
      permissions: ['parking_passes:administer'],
    });
    expect(access('POST /parking-passes/:id/bills')).toEqual({
      kind: 'permission',
      permissions: ['parking_passes:administer'],
    });
  });
});
