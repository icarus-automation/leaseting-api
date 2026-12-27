import { randomUUID } from 'node:crypto';

import { NotFoundException } from '@nestjs/common';
import { BillStatus, BillType, LateFeeBasis, LateFeePolicySource, PaymentMethod, PropertyMode } from '@prisma/client';

import { propertyScopeServiceFor } from '../../src/core/auth/property-scope.fixture';
import { PrismaService } from '../../src/core/database/prisma.service';
import { runInTenantTransaction } from '../../src/core/database/tenant-context';
import { TenantPrismaService } from '../../src/core/database/tenant-prisma.service';
import { R2StorageService } from '../../src/core/storage/r2-storage.service';
import { AuditEventsService } from '../../src/modules/audit-events/audit-events.service';
import type { PortalAccountContext } from '../../src/modules/portal/portal-session.service';
import { PortalService } from '../../src/modules/portal/portal.service';
import { PortalDocumentsService } from '../../src/modules/portal/residence/portal-documents.service';
import { PortalResidenceService } from '../../src/modules/portal/residence/portal-residence.service';
import { ResidentDocumentsService } from '../../src/modules/residents/resident-documents.service';

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const STAFF = { id: 'staff-1', name: 'Sam Staff', email: 'sam@example.com' };
const STAFF_ONLY_NOTE = 'Staff only: watch for late payment';

/**
 * What a resident can read in Residence Care against a real Postgres, as the app's own role
 * under row-level security: their own lease, receipts and shared files, and nobody else's.
 */
describe('portal isolation (Postgres)', () => {
  const prisma = new PrismaService();
  let home: Awaited<ReturnType<typeof seedOrganization>>;
  let elsewhere: Awaited<ReturnType<typeof seedOrganization>>;

  beforeAll(async () => {
    home = await seedOrganization('Portal home');
    elsewhere = await seedOrganization('Portal elsewhere');
  });

  afterAll(() => prisma.$disconnect());

  describe('documents', () => {
    it('starts every document unshared, and hides it from its own resident', async () => {
      const { ana } = home;
      const { documents } = servicesFor(home.id);

      await expect(documents.getDocuments(ana.ctx)).resolves.toEqual([]);
      await expect(documents.openDocument(ana.ctx, ana.documentId, false)).rejects.toBeInstanceOf(NotFoundException);
      await expect(documents.openDocument(ana.ctx, ana.documentId, true)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('opens a shared document for its own resident only, until staff take it back', async () => {
      const { ana, ben } = home;
      const { documents, staffDocuments } = servicesFor(home.id);
      await staffDocuments.setResidentDocumentShared(ana.documentId, true, STAFF);

      const listed = await documents.getDocuments(ana.ctx);
      expect(listed).toEqual([
        {
          id: ana.documentId,
          fileName: 'lease.pdf',
          label: 'Lease contract',
          mimeType: 'application/pdf',
          sizeBytes: 10,
          sharedAt: expect.any(Date) as Date,
        },
      ]);
      await expect(documents.openDocument(ana.ctx, ana.documentId, true)).resolves.toEqual({
        fileKey: `resident-documents/${ana.residentId}.pdf`,
        fileName: 'lease.pdf',
      });

      // Another resident of the same organization, and one of another organization.
      await expect(documents.getDocuments(ben.ctx)).resolves.toEqual([]);
      await expect(documents.openDocument(ben.ctx, ana.documentId, false)).rejects.toBeInstanceOf(NotFoundException);
      const outside = servicesFor(elsewhere.id).documents;
      await expect(outside.getDocuments(elsewhere.ana.ctx)).resolves.toEqual([]);
      await expect(outside.openDocument(elsewhere.ana.ctx, ana.documentId, false)).rejects.toBeInstanceOf(NotFoundException);

      await staffDocuments.setResidentDocumentShared(ana.documentId, false, STAFF);
      await expect(documents.getDocuments(ana.ctx)).resolves.toEqual([]);
      await expect(documents.openDocument(ana.ctx, ana.documentId, false)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('records sharing by staff and the download by the resident', async () => {
      const events = await runInTenantTransaction(prisma, home.id, (tx) =>
        tx.auditEvent.findMany({ where: { targetId: home.ana.documentId }, select: { action: true, actorName: true } }),
      );

      expect(events).toHaveLength(3);
      expect(events).toEqual(
        expect.arrayContaining([
          { action: 'RESIDENT_DOCUMENT_SHARED', actorName: 'Sam Staff' },
          { action: 'RESIDENT_DOCUMENT_DOWNLOADED', actorName: 'Ana Reyes' },
          { action: 'RESIDENT_DOCUMENT_UNSHARED', actorName: 'Sam Staff' },
        ]),
      );
    });

    it('does not let staff of another organization share it', async () => {
      await expect(
        servicesFor(elsewhere.id).staffDocuments.setResidentDocumentShared(home.ana.documentId, true, STAFF),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  it('shows each resident the terms of their own lease, without staff notes', async () => {
    const { residence } = servicesFor(home.id);

    const [lease, ...rest] = await residence.getLeases(home.ana.ctx);

    expect(rest).toEqual([]);
    expect(lease).toEqual({
      id: home.ana.leaseId,
      propertyName: 'Tower A',
      propertyAddress: '1 Test Street, Manila',
      unitNo: '1A',
      startDate: '2024-01-01',
      endDate: '2099-12-31',
      monthlyRent: '12500.00',
      rentCharges: [],
      dueDay: 5,
      lateFees: { graceDays: 3, fee: { kind: 'FIXED', amount: '500.00' } },
      deposit: { held: '25000.00', pending: '0.00' },
    });
    expect(JSON.stringify(lease)).not.toContain(STAFF_ONLY_NOTE);
    // Ben's lease ended, so he has no active terms, and Ana's never stand in for them.
    await expect(residence.getLeases(home.ben.ctx)).resolves.toEqual([]);
  });

  it('gives a receipt for the resident’s own confirmed payment only', async () => {
    const { portal } = servicesFor(home.id);

    const receipt = await portal.getPayment(home.ana.ctx, home.ana.paymentId);

    expect(receipt).toMatchObject({
      bill: { label: 'Security deposit', isDeposit: true },
      receipt: { receivedFrom: 'Ana Reyes', propertyName: 'Tower A', unitNo: '1A', organization: { name: 'Portal home' } },
    });
    await expect(portal.getPayment(home.ben.ctx, home.ana.paymentId)).rejects.toBeInstanceOf(NotFoundException);
    await expect(portal.getPayment(home.ana.ctx, home.ana.voidedPaymentId)).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      servicesFor(elsewhere.id).portal.getPayment(elsewhere.ana.ctx, home.ana.paymentId),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('gives the office’s contact details, and the property’s to residents who live there', async () => {
    const { residence } = servicesFor(home.id);

    await expect(residence.getContact(home.ana.ctx)).resolves.toEqual({
      office: {
        name: 'Portal home',
        addressLine: null,
        city: null,
        phone: '(02) 8123 4567',
        email: 'office@example.com',
        officeHours: 'Mon to Sat, 9 AM to 6 PM',
      },
      property: {
        name: 'Tower A',
        addressLine: '1 Test Street',
        city: 'Manila',
        contactName: 'Front desk',
        phone: '0917 000 0000',
        email: null,
        officeHours: null,
      },
    });
    await expect(residence.getContact(home.ben.ctx)).resolves.toMatchObject({ property: null });
  });

  function servicesFor(organizationId: string) {
    const tenant = new TenantPrismaService(
      { session: { session: { activeOrganizationId: organizationId } } } as never,
      prisma,
    );
    const audit = new AuditEventsService(tenant);
    return {
      documents: new PortalDocumentsService(prisma, tenant, audit),
      residence: new PortalResidenceService(prisma),
      portal: new PortalService(prisma, tenant, {} as never, {} as never, {} as never),
      staffDocuments: new ResidentDocumentsService(
        prisma,
        tenant,
        {} as R2StorageService,
        propertyScopeServiceFor(),
        audit,
      ),
    };
  }

  /** Ana is on an active lease with a paid deposit. Ben's lease has ended. Each has one document on file. */
  async function seedOrganization(name: string) {
    const { id } = await prisma.organization.create({
      data: {
        name,
        slug: `portal-isolation-${randomUUID()}`,
        contactEmail: 'office@example.com',
        contactPhone: '(02) 8123 4567',
        officeHours: 'Mon to Sat, 9 AM to 6 PM',
      },
    });
    return runInTenantTransaction(prisma, id, async (tx) => {
      const type = await tx.propertyType.create({ data: { organizationId: id, name: 'Building' } });
      const property = await tx.property.create({
        data: {
          organizationId: id,
          propertyTypeId: type.id,
          name: 'Tower A',
          addressLine: '1 Test Street',
          city: 'Manila',
          mode: PropertyMode.RENTAL,
          contactName: 'Front desk',
          contactPhone: '0917 000 0000',
        },
      });
      const floor = await tx.floor.create({ data: { organizationId: id, propertyId: property.id, level: 1 } });

      const resident = async (firstName: string, lastName: string, unitNo: string, endDate: string) => {
        const { id: residentId } = await tx.resident.create({
          data: { organizationId: id, firstName, lastName, contactNo: '09170000000' },
        });
        const unit = await tx.unit.create({
          data: { organizationId: id, propertyId: property.id, floorId: floor.id, unitNo },
        });
        const lease = await tx.lease.create({
          data: {
            organizationId: id,
            unitId: unit.id,
            residentId,
            startDate: day('2024-01-01'),
            endDate: day(endDate),
            monthlyRent: 12500,
            dueDay: 5,
            notes: STAFF_ONLY_NOTE,
            autoLateFeesEnabled: true,
            lateFeeSource: LateFeePolicySource.CUSTOM,
            lateFeeGraceDays: 3,
            lateFeeBasis: LateFeeBasis.FIXED,
            lateFeeFixedAmount: 500,
          },
        });
        const document = await tx.residentDocument.create({
          data: {
            organizationId: id,
            residentId,
            fileKey: `resident-documents/${residentId}.pdf`,
            fileName: 'lease.pdf',
            mimeType: 'application/pdf',
            sizeBytes: 10,
            label: 'Lease contract',
          },
        });
        const ctx: PortalAccountContext = {
          userId: randomUUID(),
          residentId,
          organizationId: id,
          email: `${firstName.toLowerCase()}@example.com`,
          firstName,
          lastName,
        };
        return { residentId, leaseId: lease.id, documentId: document.id, ctx };
      };

      const ana = await resident('Ana', 'Reyes', '1A', '2099-12-31');
      const ben = await resident('Ben', 'Cruz', '1B', '2024-12-31');
      const bill = await tx.bill.create({
        data: {
          organizationId: id,
          residentId: ana.residentId,
          leaseId: ana.leaseId,
          type: BillType.OTHER,
          chargeName: 'Security deposit',
          isDeposit: true,
          amount: 25000,
          dueDate: day('2024-01-01'),
          status: BillStatus.PAID,
          paidAt: day('2024-01-01'),
        },
      });
      await tx.depositLedger.create({ data: { organizationId: id, leaseId: ana.leaseId, heldBalance: 25000 } });
      const payment = (voided: boolean) =>
        tx.payment.create({
          data: {
            organizationId: id,
            billId: bill.id,
            amount: 25000,
            paidOn: day('2024-01-01'),
            method: PaymentMethod.CASH,
            acknowledgementNo: `AR-${randomUUID()}`,
            ...(voided && { voidedAt: day('2024-01-02'), voidReason: 'Entered twice' }),
          },
        });
      return {
        id,
        ana: { ...ana, paymentId: (await payment(false)).id, voidedPaymentId: (await payment(true)).id },
        ben,
      };
    });
  }
});
