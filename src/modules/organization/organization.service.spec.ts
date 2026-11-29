import { BadRequestException, NotFoundException, ValidationPipe } from '@nestjs/common';

import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { UpdateOrganizationDTO } from './dto/update-organization.dto';
import { ORGANIZATION_SELECT } from './organization-patch';
import { OrganizationService } from './organization.service';

describe('OrganizationService', () => {
  const client = {
    organization: { findUnique: jest.fn(), update: jest.fn() },
  };
  const prisma = {
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({ ...client, $executeRaw: jest.fn() })),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new OrganizationService(
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    prisma as unknown as PrismaService,
    audit as never,
  );

  const current = {
    id: 'org-1',
    name: 'Icarus.Automation',
    addressLine: null,
    city: 'Quezon City',
    contactEmail: null,
    logo: null,
  };

  beforeEach(() => jest.clearAllMocks());

  it('throws Organization not found when GET has no row', async () => {
    client.organization.findUnique.mockResolvedValue(null);

    await expect(service.getOrganization()).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.getOrganization()).rejects.toThrow('Organization not found');
    expect(client.organization.findUnique).toHaveBeenCalledWith({
      where: { id: 'org-1' },
      select: ORGANIZATION_SELECT,
    });
  });

  it('does not call update when the patch matches the current row', async () => {
    client.organization.findUnique.mockResolvedValue(current);

    const result = await service.updateOrganization({
      name: 'Icarus.Automation',
      city: 'Quezon City',
    });

    expect(client.organization.update).not.toHaveBeenCalled();
    expect(result).toEqual({
      id: 'org-1',
      name: 'Icarus.Automation',
      addressLine: null,
      city: 'Quezon City',
      contactEmail: null,
      logo: null,
    });
  });

  it('calls update with only city Makati when that field changes', async () => {
    client.organization.findUnique.mockResolvedValue(current);
    client.organization.update.mockResolvedValue({
      id: 'org-1',
      name: 'Icarus.Automation',
      addressLine: null,
      city: 'Makati',
      contactEmail: null,
      logo: null,
    });

    const result = await service.updateOrganization({ city: 'Makati' });

    expect(client.organization.update).toHaveBeenCalledWith({
      where: { id: 'org-1' },
      data: { city: 'Makati' },
      select: ORGANIZATION_SELECT,
    });
    expect(result).toEqual({
      id: 'org-1',
      name: 'Icarus.Automation',
      addressLine: null,
      city: 'Makati',
      contactEmail: null,
      logo: null,
    });
  });
});

describe('UpdateOrganizationDTO', () => {
  const pipe = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true });
  const validate = (body: object) =>
    pipe.transform(body, { type: 'body', metatype: UpdateOrganizationDTO });

  it('rejects { name: null } with 400', async () => {
    await expect(validate({ name: null })).rejects.toBeInstanceOf(BadRequestException);
    await expect(validate({ name: null })).rejects.toMatchObject({ status: 400 });
  });

  it('rejects { slug: x } with 400', async () => {
    await expect(validate({ slug: 'x' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(validate({ slug: 'x' })).rejects.toMatchObject({ status: 400 });
  });

  it('turns { city: empty string } into { city: null }', async () => {
    const result = (await validate({ city: '' })) as UpdateOrganizationDTO;
    expect(result.city).toBe(null);
  });
});
