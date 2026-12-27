import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { CreateMaintenanceCommentDTO, CreateStaffMaintenanceCommentDTO } from './dto/create-maintenance-comment.dto';
import { MaintenanceRequestCommentsService } from './maintenance-request-comments.service';
import { MAX_COMMENT_LENGTH, MAX_IDEMPOTENCY_KEY_LENGTH } from './maintenance-request.constants';
import {
  portalRequestDetailInclude,
  portalRequestInclude,
  staffRequestInclude,
  toPortalDetailResponse,
  toStaffDetailResponse,
} from './maintenance-request.response';
import { MaintenanceRequestsService } from './maintenance-requests.service';

describe('MaintenanceRequestCommentsService', () => {
  // The only two models a comment may touch: writing one never changes the request.
  const tx = {
    $executeRaw: jest.fn(),
    maintenanceRequest: { findFirst: jest.fn() },
    maintenanceRequestComment: { create: jest.fn() },
  };
  const prisma = { $transaction: jest.fn() };
  const requests = {
    assertRequestInScope: jest.fn(),
    getMaintenanceRequest: jest.fn(),
    getResidentMaintenanceRequest: jest.fn(),
  };
  const service = new MaintenanceRequestCommentsService(
    prisma as unknown as PrismaService,
    { client: {}, organizationId: 'org-1' } as unknown as TenantPrismaService,
    requests as unknown as MaintenanceRequestsService,
  );
  const resident = { residentId: 'resident-1', userId: 'resident-user' };

  const written = () => (tx.maintenanceRequestComment.create.mock.calls[0] as [{ data: object }])[0].data;

  beforeEach(() => {
    jest.resetAllMocks();
    prisma.$transaction.mockImplementation((run: (client: typeof tx) => Promise<unknown>) => run(tx));
    tx.maintenanceRequest.findFirst.mockResolvedValue({ id: 'req-1' });
  });

  it.each([true, false])('writes a staff comment with isInternal %s as it was sent', async (isInternal) => {
    requests.getMaintenanceRequest.mockResolvedValue({ id: 'req-1' });

    await expect(service.addStaffComment('req-1', { body: 'On our way.', isInternal }, 'staff-1')).resolves.toEqual({
      id: 'req-1',
    });

    expect(written()).toEqual({
      organizationId: 'org-1',
      requestId: 'req-1',
      body: 'On our way.',
      isInternal,
      byResident: false,
      authorUserId: 'staff-1',
    });
  });

  it('checks property limits before it writes a staff comment', async () => {
    requests.assertRequestInScope.mockRejectedValue(new Error('another property'));

    await expect(service.addStaffComment('req-1', { body: 'Hi', isInternal: false }, 'staff-1')).rejects.toThrow(
      'another property',
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("writes a resident's comment as a reply on their own request, never as internal", async () => {
    const sneaky = { body: 'Still leaking.', isInternal: true } as CreateMaintenanceCommentDTO;

    await service.addResidentComment(resident, 'req-1', sneaky, 'key-1');

    expect(tx.maintenanceRequest.findFirst).toHaveBeenCalledWith({
      where: { id: 'req-1', residentId: 'resident-1' },
      select: { id: true },
    });
    expect(written()).toEqual({
      organizationId: 'org-1',
      requestId: 'req-1',
      body: 'Still leaking.',
      isInternal: false,
      byResident: true,
      authorUserId: 'resident-user',
      idempotencyKey: 'key-1',
    });
  });

  it("answers 404 for another resident's request and writes nothing", async () => {
    tx.maintenanceRequest.findFirst.mockResolvedValue(null);

    await expect(service.addResidentComment(resident, 'req-2', { body: 'Hello' })).rejects.toBeInstanceOf(NotFoundException);
    expect(tx.maintenanceRequestComment.create).not.toHaveBeenCalled();
  });

  it('answers a repeated key with the thread as it stands, and passes any other failure on', async () => {
    const duplicate = new Prisma.PrismaClientKnownRequestError('unique', { code: 'P2002', clientVersion: 'test' });
    tx.maintenanceRequestComment.create.mockRejectedValue(duplicate);
    requests.getResidentMaintenanceRequest.mockResolvedValue({ id: 'req-1' });

    await expect(service.addResidentComment(resident, 'req-1', { body: 'Hello' }, 'key-1')).resolves.toEqual({ id: 'req-1' });
    await expect(service.addResidentComment(resident, 'req-1', { body: 'Hello' })).rejects.toBe(duplicate);

    tx.maintenanceRequestComment.create.mockRejectedValue(new Error('database down'));
    await expect(service.addResidentComment(resident, 'req-1', { body: 'Hello' }, 'key-1')).rejects.toThrow('database down');
  });

  it('refuses an idempotency key past the limit', async () => {
    const key = 'k'.repeat(MAX_IDEMPOTENCY_KEY_LENGTH + 1);

    await expect(service.addResidentComment(resident, 'req-1', { body: 'Hello' }, key)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('the thread in a response', () => {
  const at = (hour: number) => new Date(Date.UTC(2026, 11, 27, hour));
  const comment = (id: string, over: object) => ({ id, body: id, createdAt: at(1), byResident: false, isInternal: false, author: null, ...over });
  const request = {
    id: 'req-1',
    photoKeys: [],
    resolutionPhotoKeys: [],
    reopenPhotoKeys: [],
    rounds: [],
    createdAt: at(0),
    updatedAt: at(0),
    startedAt: null,
    resolvedAt: null,
    reopenedAt: null,
    cancelledAt: null,
  };

  it('never asks the database for an internal note on a portal read, or on a list row', () => {
    expect(portalRequestDetailInclude.comments.where).toEqual({ isInternal: false });
    expect(portalRequestInclude.comments.where).toEqual({ isInternal: false });
    expect(staffRequestInclude.comments.where).toEqual({ isInternal: false });
    expect(Object.keys(portalRequestDetailInclude.comments.select)).toEqual(['id', 'body', 'createdAt', 'byResident']);
  });

  it('gives the resident the message and which side wrote it, and nothing else', () => {
    const row = { ...request, comments: [comment('reply', { author: { id: 'staff-1', name: 'Sam Staff' } })] };

    const response = toPortalDetailResponse(row as never);

    expect(response.comments).toEqual([{ id: 'reply', body: 'reply', createdAt: at(1), byResident: false }]);
    expect(response.latestReply).toEqual({ at: at(1), byResident: false });
  });

  it('gives staff the notes too, but never counts one as the latest reply', () => {
    const sam = { id: 'staff-1', name: 'Sam Staff' };
    const comments = [
      comment('question', { byResident: true }),
      comment('note', { createdAt: at(2), isInternal: true, author: sam }),
    ];

    const response = toStaffDetailResponse({ ...request, comments } as never);

    expect(response.comments.map(({ id, isInternal, by }) => ({ id, isInternal, by }))).toEqual([
      { id: 'question', isInternal: false, by: null },
      { id: 'note', isInternal: true, by: sam },
    ]);
    expect(response.latestReply).toEqual({ at: at(1), byResident: true });
    expect(toStaffDetailResponse({ ...request, comments: [comments[1]] } as never).latestReply).toBeNull();
  });
});

describe('comment DTOs', () => {
  const PIPE = { whitelist: true, forbidNonWhitelisted: true };
  const refused = async (dto: new () => object, body: object) =>
    (await validate(plainToInstance(dto, body), PIPE)).map((error) => error.property);

  it('makes staff say whether a comment is internal', async () => {
    await expect(refused(CreateStaffMaintenanceCommentDTO, { body: 'Hi' })).resolves.toEqual(['isInternal']);
    await expect(refused(CreateStaffMaintenanceCommentDTO, { body: 'Hi', isInternal: 'false' })).resolves.toEqual(['isInternal']);
    await expect(refused(CreateStaffMaintenanceCommentDTO, { body: 'Hi', isInternal: true })).resolves.toEqual([]);
  });

  it('refuses a resident body that mentions isInternal at all', async () => {
    await expect(refused(CreateMaintenanceCommentDTO, { body: 'Hi', isInternal: false })).resolves.toEqual(['isInternal']);
    await expect(refused(CreateMaintenanceCommentDTO, { body: 'Hi' })).resolves.toEqual([]);
  });

  it.each(['', '   ', 'x'.repeat(MAX_COMMENT_LENGTH + 1), 5])('refuses the message %p', async (body) => {
    await expect(refused(CreateMaintenanceCommentDTO, { body })).resolves.toEqual(['body']);
  });
});
