import { NotFoundException } from '@nestjs/common';
import { AuditAction, AuditTargetType } from '@prisma/client';

import { propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';
import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { AuditEventInput, AuditEventsService } from '../audit-events/audit-events.service';
import {
  documentContentDisposition,
  ResidentDocumentsService,
} from './resident-documents.service';

const tx = {
  residentDocument: { create: jest.fn(), update: jest.fn(), delete: jest.fn() },
  lease: { findFirst: jest.fn() },
};

jest.mock('../../core/database/tenant-context', () => ({
  runInTenantTransaction: (_prisma: unknown, _org: unknown, fn: (client: typeof tx) => unknown) => fn(tx),
}));

const actor = { id: 'user-1', name: 'Ada Admin', email: 'ada@example.com' };

const document = {
  id: 'doc-1',
  organizationId: 'org-1',
  residentId: 'resident-1',
  fileKey: 'resident-documents/file.pdf',
  fileName: 'Contract.pdf',
  mimeType: 'application/pdf',
  sizeBytes: 5,
  label: 'Lease contract',
  sharedAt: null as Date | null,
  createdAt: new Date('2026-03-01T00:00:00.000Z'),
};

describe('ResidentDocumentsService', () => {
  const client = {
    resident: { findFirst: jest.fn() },
    residentDocument: { findFirst: jest.fn() },
  };
  const storage = {
    uploadObject: jest.fn(),
    deleteObject: jest.fn(),
    getObject: jest.fn(),
  };
  const audit = { record: jest.fn<Promise<void>, [unknown, AuditEventInput]>() };
  const service = new ResidentDocumentsService(
    {} as PrismaService,
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    storage as unknown as R2StorageService,
    propertyScopeServiceFor(),
    audit as unknown as AuditEventsService,
  );
  const file = {
    buffer: Buffer.from('hello'),
    originalname: 'Contract.pdf',
    mimetype: 'application/pdf',
    size: 5,
  } as Express.Multer.File;

  beforeEach(() => {
    jest.clearAllMocks();
    tx.lease.findFirst.mockResolvedValue({ unit: { propertyId: 'property-1' } });
    audit.record.mockResolvedValue(undefined);
  });

  it('uploads inside the transaction and records the file, not its bytes', async () => {
    client.resident.findFirst.mockResolvedValue({ id: 'resident-1' });
    storage.uploadObject.mockResolvedValue(document.fileKey);
    tx.residentDocument.create.mockResolvedValue(document);

    const response = await service.uploadResidentDocument('resident-1', { label: ' Lease contract ' }, file, actor);

    expect(response).toEqual({
      id: 'doc-1',
      fileName: 'Contract.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 5,
      label: 'Lease contract',
      sharedAt: null,
      createdAt: document.createdAt,
    });
    expect(response).not.toHaveProperty('url');
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: AuditAction.RESIDENT_DOCUMENT_UPLOADED,
        target: { type: AuditTargetType.RESIDENT_DOCUMENT, id: 'doc-1', label: 'Lease contract' },
        propertyId: 'property-1',
        after: { label: 'Lease contract', fileName: 'Contract.pdf' },
      }),
    );
  });

  it('shares a file with its tenant, takes it back, and records both', async () => {
    const sharedAt = new Date('2026-12-27T02:00:00.000Z');
    client.residentDocument.findFirst.mockResolvedValue(document);
    tx.residentDocument.update.mockResolvedValue({ ...document, sharedAt });

    const shared = await service.setResidentDocumentShared('doc-1', true, actor);

    expect(shared.sharedAt).toBe(sharedAt);
    expect(tx.residentDocument.update).toHaveBeenCalledWith({
      where: { id: 'doc-1' },
      data: { sharedAt: expect.any(Date) as Date },
    });
    expect(audit.record.mock.calls[0][1]).toMatchObject({
      action: AuditAction.RESIDENT_DOCUMENT_SHARED,
      propertyId: 'property-1',
      before: { sharedWithTenant: 'No' },
      after: { sharedWithTenant: 'Yes' },
    });

    client.residentDocument.findFirst.mockResolvedValue({ ...document, sharedAt });
    tx.residentDocument.update.mockResolvedValue(document);

    const unshared = await service.setResidentDocumentShared('doc-1', false, actor);

    expect(unshared.sharedAt).toBeNull();
    expect(tx.residentDocument.update).toHaveBeenLastCalledWith({ where: { id: 'doc-1' }, data: { sharedAt: null } });
    expect(audit.record.mock.calls[1][1]).toMatchObject({ action: AuditAction.RESIDENT_DOCUMENT_UNSHARED });
  });

  it('writes nothing when the file is already shared as asked', async () => {
    client.residentDocument.findFirst.mockResolvedValue(document);

    await expect(service.setResidentDocumentShared('doc-1', false, actor)).resolves.toMatchObject({ sharedAt: null });

    expect(tx.residentDocument.update).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('removes the uploaded object when the audit insert fails', async () => {
    client.resident.findFirst.mockResolvedValue({ id: 'resident-1' });
    storage.uploadObject.mockResolvedValue(document.fileKey);
    tx.residentDocument.create.mockResolvedValue(document);
    audit.record.mockRejectedValue(new Error('insert failed'));

    await expect(service.uploadResidentDocument('resident-1', {}, file, actor)).rejects.toThrow('insert failed');
    expect(storage.deleteObject).toHaveBeenCalledWith(document.fileKey);
    expect(storage.getObject).not.toHaveBeenCalled();
  });

  it('records the view and hands back the object to stream, and a download as its own action', async () => {
    client.residentDocument.findFirst.mockResolvedValue(document);

    const viewed = await service.openResidentDocument('doc-1', actor, false);

    expect(audit.record.mock.calls[0][1]).toMatchObject({
      action: AuditAction.RESIDENT_DOCUMENT_VIEWED,
      target: { type: AuditTargetType.RESIDENT_DOCUMENT, id: 'doc-1', label: 'Lease contract' },
      propertyId: 'property-1',
      after: { label: 'Lease contract', fileName: 'Contract.pdf' },
    });
    expect(viewed).toEqual({ fileKey: document.fileKey, fileName: 'Contract.pdf' });
    // The controller streams the object, so the service never reads it.
    expect(storage.getObject).not.toHaveBeenCalled();

    await service.openResidentDocument('doc-1', actor, true);

    expect(audit.record.mock.calls[1][1]).toMatchObject({ action: AuditAction.RESIDENT_DOCUMENT_DOWNLOADED });
  });

  it('names the file inline or as an attachment, and keeps non-ASCII names valid in the header', () => {
    expect(documentContentDisposition('Contract.pdf', false)).toBe('inline; filename="Contract.pdf"');
    expect(documentContentDisposition('Contract.pdf', true)).toBe('attachment; filename="Contract.pdf"');
    expect(documentContentDisposition('ID "front"\r\n.pdf', false)).toBe('inline; filename="ID front.pdf"');
    expect(documentContentDisposition('María – ID.pdf', true)).toBe(
      `attachment; filename="Mar_a _ ID.pdf"; filename*=UTF-8''Mar%C3%ADa%20%E2%80%93%20ID.pdf`,
    );
  });

  it('returns no bytes when the view could not be recorded', async () => {
    client.residentDocument.findFirst.mockResolvedValue(document);
    audit.record.mockRejectedValue(new Error('insert failed'));

    await expect(service.openResidentDocument('doc-1', actor, false)).rejects.toThrow('insert failed');
    expect(storage.getObject).not.toHaveBeenCalled();
  });

  it('answers 404 when the document row is missing', async () => {
    client.residentDocument.findFirst.mockResolvedValue(null);

    await expect(service.openResidentDocument('missing', actor, false)).rejects.toBeInstanceOf(NotFoundException);
    expect(audit.record).not.toHaveBeenCalled();
    expect(storage.getObject).not.toHaveBeenCalled();
  });

  it('deletes the row and records it before removing the object', async () => {
    client.residentDocument.findFirst.mockResolvedValue(document);
    tx.residentDocument.delete.mockResolvedValue(document);

    await service.deleteResidentDocument('doc-1', actor);

    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: AuditAction.RESIDENT_DOCUMENT_DELETED,
        target: { type: AuditTargetType.RESIDENT_DOCUMENT, id: 'doc-1', label: 'Lease contract' },
        propertyId: 'property-1',
        before: { label: 'Lease contract', fileName: 'Contract.pdf' },
        after: { status: 'Deleted' },
      }),
    );
    expect(storage.deleteObject).toHaveBeenCalledWith(document.fileKey);
  });

  it('leaves the object in place when the delete event fails', async () => {
    client.residentDocument.findFirst.mockResolvedValue(document);
    tx.residentDocument.delete.mockResolvedValue(document);
    audit.record.mockRejectedValue(new Error('insert failed'));

    await expect(service.deleteResidentDocument('doc-1', actor)).rejects.toThrow('insert failed');
    expect(storage.deleteObject).not.toHaveBeenCalled();
  });
});
