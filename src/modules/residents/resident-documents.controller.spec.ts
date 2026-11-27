import { Readable, Writable } from 'node:stream';

import { NotFoundException } from '@nestjs/common';
import type { UserSession } from '@thallesp/nestjs-better-auth';
import type { Response } from 'express';

import { R2StorageService } from '../../core/storage/r2-storage.service';
import { ResidentDocumentsController } from './resident-documents.controller';
import { ResidentDocumentsService } from './resident-documents.service';

const session = { user: { id: 'user-1', name: 'Ada Admin', email: 'ada@example.com' } } as unknown as UserSession;

/** A writable response that keeps the headers and bytes it was given. */
function fakeResponse(): { res: Response; headers: Record<string, string>; body: () => string } {
  const headers: Record<string, string> = {};
  const chunks: Buffer[] = [];
  const writable = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      chunks.push(chunk);
      callback();
    },
  });
  const res = Object.assign(writable, {
    set(values: Record<string, string>) {
      Object.assign(headers, values);
      return res;
    },
  });
  return { res: res as unknown as Response, headers, body: () => Buffer.concat(chunks).toString('utf8') };
}

describe('ResidentDocumentsController file route', () => {
  const service = { openResidentDocument: jest.fn() };
  const storage = { getObject: jest.fn() };
  const controller = new ResidentDocumentsController(
    service as unknown as ResidentDocumentsService,
    storage as unknown as R2StorageService,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    service.openResidentDocument.mockResolvedValue({
      fileKey: 'resident-documents/file.pdf',
      fileName: 'Valid ID.pdf',
    });
  });

  it('streams the file inline after the view is recorded', async () => {
    const steps: string[] = [];
    service.openResidentDocument.mockImplementation(() => {
      steps.push('record');
      return Promise.resolve({ fileKey: 'resident-documents/file.pdf', fileName: 'Valid ID.pdf' });
    });
    storage.getObject.mockImplementation(() => {
      steps.push('read');
      return Promise.resolve({ stream: Readable.from(Buffer.from('%PDF-1.4')), contentType: 'application/pdf', contentLength: 8 });
    });
    const { res, headers, body } = fakeResponse();

    await controller.openResidentDocument(session, 'doc-1', {}, res);

    expect(steps).toEqual(['record', 'read']);
    expect(service.openResidentDocument).toHaveBeenCalledWith(
      'doc-1',
      { id: 'user-1', name: 'Ada Admin', email: 'ada@example.com' },
      false,
    );
    expect(storage.getObject).toHaveBeenCalledWith('resident-documents/file.pdf');
    expect(headers).toEqual({
      'Content-Type': 'application/pdf',
      'Content-Length': '8',
      'Cache-Control': 'private, no-store',
      'Content-Disposition': 'inline; filename="Valid ID.pdf"',
    });
    expect(body()).toBe('%PDF-1.4');
  });

  it('sends a download as an attachment', async () => {
    storage.getObject.mockResolvedValue({ stream: Readable.from(Buffer.from('x')), contentType: 'image/png', contentLength: 1 });
    const { res, headers } = fakeResponse();

    await controller.openResidentDocument(session, 'doc-1', { download: true }, res);

    expect(service.openResidentDocument).toHaveBeenCalledWith('doc-1', expect.anything(), true);
    expect(headers['Content-Disposition']).toBe('attachment; filename="Valid ID.pdf"');
  });

  it('answers 404 File not found, with no file headers, when the object is gone', async () => {
    storage.getObject.mockResolvedValue(null);
    const { res, headers } = fakeResponse();

    const opening = controller.openResidentDocument(session, 'doc-1', {}, res);

    await expect(opening).rejects.toBeInstanceOf(NotFoundException);
    await expect(opening).rejects.toThrow('File not found');
    expect(headers).toEqual({});
  });

  it('reads nothing when the service refuses the document', async () => {
    service.openResidentDocument.mockRejectedValue(new NotFoundException('Document not found'));
    const { res } = fakeResponse();

    await expect(controller.openResidentDocument(session, 'missing', {}, res)).rejects.toBeInstanceOf(NotFoundException);
    expect(storage.getObject).not.toHaveBeenCalled();
  });
});
