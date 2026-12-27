import { BadRequestException } from '@nestjs/common';
import { PaymentDestinationType } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import {
  destinationPayee,
  maskedDestinationNumber,
  PaymentDestinationsService,
  toDestinationResponse,
  toResidentDestinationResponse,
} from './payment-destinations.service';
import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { limitedTo, propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';
import { CreatePaymentDestinationDTO } from './dto/create-payment-destination.dto';
import { UpdatePaymentDestinationDTO } from './dto/update-payment-destination.dto';
import { DESTINATION_FIELD_ERRORS } from './payment-method.rules';

// optimize-qr-image.spec.ts covers the image work.
jest.mock('../../core/media/optimize-qr-image', () => ({
  optimizeQrImage: jest.fn((file: Express.Multer.File) => Promise.resolve({ ...file, size: 1 })),
}));

describe('PaymentDestinationsService', () => {
  const client = {
    paymentDestination: { findMany: jest.fn(), findFirst: jest.fn(), create: jest.fn(), update: jest.fn() },
    property: { findFirst: jest.fn() },
  };
  const storage = { uploadObject: jest.fn(), deleteObject: jest.fn() };
  const prisma = {
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({ ...client, $executeRaw: jest.fn() })),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new PaymentDestinationsService(
    prisma as unknown as PrismaService,
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    storage as unknown as R2StorageService,
    propertyScopeServiceFor(),
    audit as never,
  );
  const qr = { originalname: 'qr.png' } as Express.Multer.File;

  const destination = (overrides: Record<string, unknown> = {}) => ({
    id: 'dest-1',
    organizationId: 'org-1',
    displayName: 'GCash',
    type: PaymentDestinationType.E_WALLET,
    providerName: 'GCash',
    accountName: 'Ada',
    accountNumber: '0917',
    network: null,
    walletAddress: null,
    qrImageKey: 'payment-destination-qr/old.png',
    instructions: null,
    isEnabled: true,
    displayOrder: 0,
    propertyId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  });
  const crypto = () =>
    destination({
      id: 'dest-usdt',
      displayName: 'USDT (TRC20)',
      type: PaymentDestinationType.CRYPTO,
      providerName: 'USDT',
      accountName: null,
      accountNumber: null,
      network: 'TRC20',
      walletAddress: 'TQ5n8Lxk',
    });
  const writtenData = (mock: jest.Mock) => (mock.mock.calls as [{ data: Record<string, unknown> }][])[0][0].data;

  beforeEach(() => {
    jest.clearAllMocks();
    storage.uploadObject.mockResolvedValue('payment-destination-qr/new.png');
    client.paymentDestination.create.mockImplementation(({ data }: { data: Record<string, unknown> }) => destination(data));
    client.paymentDestination.update.mockImplementation(({ data }: { data: Record<string, unknown> }) => destination(data));
  });

  it('uses property destinations when the property has any enabled', async () => {
    client.paymentDestination.findMany.mockResolvedValueOnce([destination({ propertyId: 'prop-1' })]);

    const result = await service.getEffectiveDestinations('prop-1');

    expect(result).toHaveLength(1);
    expect(client.paymentDestination.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          organizationId: 'org-1',
          propertyId: 'prop-1',
          isEnabled: true,
        }) as Record<string, unknown>,
      }),
    );
    expect(client.paymentDestination.findMany).toHaveBeenCalledTimes(1);
  });

  it('falls back to organization destinations when the property has none', async () => {
    client.paymentDestination.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([destination()]);

    const result = await service.getEffectiveDestinations('prop-1');

    expect(result).toHaveLength(1);
    expect(client.paymentDestination.findMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: expect.objectContaining({
          organizationId: 'org-1',
          propertyId: null,
          isEnabled: true,
        }) as Record<string, unknown>,
      }),
    );
  });

  describe('destination choices', () => {
    it('lists enabled destinations with only what a picker shows, the account masked', async () => {
      client.paymentDestination.findMany.mockResolvedValueOnce([
        { id: 'dest-1', displayName: 'GCash', type: PaymentDestinationType.E_WALLET, providerName: 'GCash', accountNumber: '0917 555 7907', walletAddress: null, propertyId: null },
        { id: 'dest-usdt', displayName: 'USDT', type: PaymentDestinationType.CRYPTO, providerName: 'USDT', accountNumber: null, walletAddress: 'TQ5n8LxkPq9ZoKt', propertyId: 'prop-1' },
      ]);

      const choices = await service.getDestinationChoices();

      expect(choices).toEqual([
        { id: 'dest-1', displayName: 'GCash', type: PaymentDestinationType.E_WALLET, providerName: 'GCash', maskedNumber: '•••• 7907', propertyId: null },
        { id: 'dest-usdt', displayName: 'USDT', type: PaymentDestinationType.CRYPTO, providerName: 'USDT', maskedNumber: 'TQ5n8L…ZoKt', propertyId: 'prop-1' },
      ]);
      const [args] = client.paymentDestination.findMany.mock.calls[0] as [{ where: unknown; select: Record<string, boolean> }];
      expect(args.where).toEqual({ organizationId: 'org-1', isEnabled: true });
      expect(Object.keys(args.select).sort()).toEqual(
        ['accountNumber', 'displayName', 'id', 'propertyId', 'providerName', 'type', 'walletAddress'],
      );
    });

    it("keeps a caller with property limits to their properties' and the organization's destinations", async () => {
      const limited = new PaymentDestinationsService(
        prisma as unknown as PrismaService,
        { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
        storage as unknown as R2StorageService,
        propertyScopeServiceFor(limitedTo('prop-1')),
        audit as never,
      );
      client.paymentDestination.findMany.mockResolvedValueOnce([]);

      await limited.getDestinationChoices();

      const [args] = client.paymentDestination.findMany.mock.calls[0] as [{ where: unknown }];
      expect(args.where).toEqual(limitedTo('prop-1').paymentDestinationWhere({ organizationId: 'org-1', isEnabled: true }));
    });

    it('masks the same way the client picker does, short numbers included', () => {
      const bank = (accountNumber: string | null) => ({ type: PaymentDestinationType.BANK_TRANSFER, accountNumber, walletAddress: null });
      const wallet = (walletAddress: string | null) => ({ type: PaymentDestinationType.CRYPTO, accountNumber: null, walletAddress });

      expect(maskedDestinationNumber(bank('1234 5678 9012'))).toBe('•••• 9012');
      expect(maskedDestinationNumber(bank('0917'))).toBe('0917');
      expect(maskedDestinationNumber(bank(null))).toBe('');
      expect(maskedDestinationNumber(wallet('TQ5n8LxkPq9ZoKt'))).toBe('TQ5n8L…ZoKt');
      expect(maskedDestinationNumber(wallet('TQ5n8Lxk'))).toBe('TQ5n8Lxk');
    });
  });

  describe('createDestination', () => {
    it('stores a crypto destination with its network and wallet address and no account pair', async () => {
      await service.createDestination(
        {
          displayName: ' USDT (TRC20) ',
          type: PaymentDestinationType.CRYPTO,
          providerName: 'USDT',
          network: 'TRC20',
          walletAddress: 'TQ5n8Lxk',
        },
        qr,
      );

      expect(writtenData(client.paymentDestination.create)).toMatchObject({
        displayName: 'USDT (TRC20)',
        type: PaymentDestinationType.CRYPTO,
        providerName: 'USDT',
        accountName: null,
        accountNumber: null,
        network: 'TRC20',
        walletAddress: 'TQ5n8Lxk',
        qrImageKey: 'payment-destination-qr/new.png',
      });
      // The optimized file, not the upload as it came.
      expect(storage.uploadObject).toHaveBeenCalledWith({ ...qr, size: 1 }, 'payment-destination-qr');
    });

    it('rejects crypto without a network before uploading the QR', async () => {
      await expect(
        service.createDestination(
          { displayName: 'USDT', type: PaymentDestinationType.CRYPTO, providerName: 'USDT', walletAddress: 'TQ5n8Lxk' },
          qr,
        ),
      ).rejects.toThrow(new BadRequestException(DESTINATION_FIELD_ERRORS.cryptoRequired));
      expect(storage.uploadObject).not.toHaveBeenCalled();
    });

    it('rejects a blank provider', async () => {
      await expect(
        service.createDestination(
          {
            displayName: 'BDO',
            type: PaymentDestinationType.BANK_TRANSFER,
            providerName: '  ',
            accountName: 'Brickstone',
            accountNumber: '0012',
          },
          qr,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(client.paymentDestination.create).not.toHaveBeenCalled();
    });
  });

  describe('updateDestination', () => {
    it('switches an e-wallet to crypto and clears its account pair', async () => {
      client.paymentDestination.findFirst.mockResolvedValue(destination());

      await service.updateDestination('dest-1', {
        type: PaymentDestinationType.CRYPTO,
        network: 'TRC20',
        walletAddress: 'TQ5n8Lxk',
      });

      expect(writtenData(client.paymentDestination.update)).toMatchObject({
        type: PaymentDestinationType.CRYPTO,
        accountName: null,
        accountNumber: null,
        network: 'TRC20',
        walletAddress: 'TQ5n8Lxk',
      });
    });

    it('checks a partial edit against the stored type', async () => {
      client.paymentDestination.findFirst.mockResolvedValue(crypto());

      await expect(service.updateDestination('dest-usdt', { walletAddress: '  ' })).rejects.toThrow(
        DESTINATION_FIELD_ERRORS.cryptoRequired,
      );
      expect(client.paymentDestination.update).not.toHaveBeenCalled();
    });

    it('leaves the account fields alone when an edit does not touch them', async () => {
      client.paymentDestination.findFirst.mockResolvedValue(crypto());

      await service.updateDestination('dest-usdt', { isEnabled: false });

      const data = writtenData(client.paymentDestination.update);
      expect(data).toMatchObject({ isEnabled: false });
      expect(data).not.toHaveProperty('walletAddress');
    });
  });

  describe('request bodies', () => {
    it('reads a multipart "false" as disabling the destination', async () => {
      const body = plainToInstance(UpdatePaymentDestinationDTO, { isEnabled: 'false' });

      expect(body.isEnabled).toBe(false);
      expect(await validate(body)).toEqual([]);
    });

    it('reads an empty propertyId as the organization fallback', async () => {
      const body = plainToInstance(UpdatePaymentDestinationDTO, { propertyId: '' });

      expect(body.propertyId).toBeNull();
      expect(await validate(body)).toEqual([]);
    });

    it('moves a destination to the organization fallback', async () => {
      client.paymentDestination.findFirst.mockResolvedValue(destination({ propertyId: 'prop-1' }));

      await service.updateDestination('dest-1', { propertyId: null });

      expect(writtenData(client.paymentDestination.update)).toMatchObject({ propertyId: null });
    });

    it('requires a known destination type and refuses the old methods', async () => {
      const body = plainToInstance(CreatePaymentDestinationDTO, {
        displayName: 'Maya',
        type: 'OTHER',
        providerName: 'Maya',
        accountName: 'Ada',
        accountNumber: '0917',
      });

      expect((await validate(body)).map((error) => error.property)).toEqual(['type']);
    });
  });

  describe('resident responses', () => {
    it('fills the account lines Residence Care requires from a crypto network and wallet', () => {
      const resident = toResidentDestinationResponse(toDestinationResponse(crypto()));

      expect(resident).toMatchObject({
        type: PaymentDestinationType.CRYPTO,
        method: PaymentDestinationType.CRYPTO,
        accountName: 'USDT · TRC20',
        accountNumber: 'TQ5n8Lxk',
        network: 'TRC20',
        walletAddress: 'TQ5n8Lxk',
      });
    });

    it('keeps a bank or e-wallet account name and number as they are', () => {
      expect(destinationPayee(destination())).toEqual({ accountName: 'Ada', accountNumber: '0917' });
      expect(toResidentDestinationResponse(toDestinationResponse(destination()))).toMatchObject({
        accountName: 'Ada',
        accountNumber: '0917',
        method: PaymentDestinationType.E_WALLET,
      });
    });
  });
});
