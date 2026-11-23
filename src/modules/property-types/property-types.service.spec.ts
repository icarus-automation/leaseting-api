import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { PropertyTypesService } from './property-types.service';

describe('PropertyTypesService', () => {
  const client = {
    propertyType: { create: jest.fn(), findFirst: jest.fn(), update: jest.fn(), findMany: jest.fn() },
  };
  const prisma = {
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({ ...client, $executeRaw: jest.fn() })),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new PropertyTypesService(
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    prisma as unknown as PrismaService,
    audit as never,
  );

  it('records a property type when it is created', async () => {
    client.propertyType.create.mockResolvedValue({
      id: 'type-1',
      name: 'Boarding House',
      isArchived: false,
      _count: { properties: 0 },
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    await service.createPropertyType({ name: 'Boarding House' });

    expect(audit.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'PROPERTY_TYPE_CREATED',
        propertyId: null,
      }),
    );
    expect((audit.record.mock.calls[0] as [unknown, { target: { type: string; id: string; label: string } }])[1].target).toEqual({
      type: 'PROPERTY_TYPE',
      id: 'type-1',
      label: 'Boarding House',
    });
  });
});
