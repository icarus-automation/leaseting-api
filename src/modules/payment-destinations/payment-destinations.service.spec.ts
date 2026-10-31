import { PaymentDestinationsService } from './payment-destinations.service';
import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';

describe('PaymentDestinationsService', () => {
  const client = {
    paymentDestination: { findMany: jest.fn(), findFirst: jest.fn() },
    property: { findFirst: jest.fn() },
  };
  const service = new PaymentDestinationsService(
    {} as PrismaService,
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    { uploadObject: jest.fn(), deleteObject: jest.fn() } as unknown as R2StorageService,
    propertyScopeServiceFor(),
  );

  const destination = (overrides: Record<string, unknown> = {}) => ({
    id: 'dest-1',
    displayName: 'GCash',
    method: 'GCASH',
    accountName: 'Ada',
    accountNumber: '0917',
    instructions: null,
    isEnabled: true,
    displayOrder: 0,
    propertyId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  });

  beforeEach(() => jest.clearAllMocks());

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
    client.paymentDestination.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([destination()]);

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
});
