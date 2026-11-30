import { ConflictException, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { ArgumentsHost } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { HttpExceptionFilter, unexpectedErrorMessage } from './http-exception.filter';

function hostOf(response: object, url: string): ArgumentsHost {
  return {
    switchToHttp: () => ({
      getResponse: () => response,
      getRequest: () => ({ url }),
    }),
  } as ArgumentsHost;
}

describe('HttpExceptionFilter', () => {
  it('writes JSON when headers are not sent', () => {
    const json = jest.fn();
    const status = jest.fn().mockReturnValue({ json });
    const filter = new HttpExceptionFilter();

    filter.catch(
      new NotFoundException('Conversation not found'),
      hostOf({ headersSent: false, status }, '/api/v1/kit/conversations/x'),
    );

    expect(status).toHaveBeenCalledWith(404);
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({
        statusCode: 404,
        message: 'Conversation not found',
        path: '/api/v1/kit/conversations/x',
      }),
    );
  });

  it("passes a refusal's code and details through, and adds neither when absent", () => {
    const json = jest.fn<void, [Record<string, unknown>]>();
    const status = jest.fn().mockReturnValue({ json });
    const filter = new HttpExceptionFilter();
    const message = '2 people have this role. Give them another role before deleting it.';

    filter.catch(
      new ConflictException({ error: 'Conflict', code: 'ROLE_IN_USE', message, details: { memberCount: 2 } }),
      hostOf({ headersSent: false, status }, '/api/v1/roles/x'),
    );
    filter.catch(new NotFoundException('Role not found'), hostOf({ headersSent: false, status }, '/api/v1/roles/y'));

    const [[refusal], [notFound]] = json.mock.calls;
    expect(refusal).toMatchObject({
      statusCode: 409,
      message,
      error: 'Conflict',
      code: 'ROLE_IN_USE',
      details: { memberCount: 2 },
      path: '/api/v1/roles/x',
    });
    expect(Object.keys(refusal)).toEqual(['statusCode', 'message', 'error', 'code', 'details', 'path', 'timestamp']);
    expect(notFound).not.toHaveProperty('code');
    expect(notFound).not.toHaveProperty('details');
  });

  describe('a failure on our side', () => {
    const failWith = (exception: unknown) => {
      const json = jest.fn<void, [Record<string, unknown>]>();
      const status = jest.fn().mockReturnValue({ json });
      const filter = new HttpExceptionFilter();
      const log = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const request = {
        url: '/api/v1/parking-terminals',
        method: 'GET',
        session: { user: { id: 'user-1' }, session: { activeOrganizationId: 'org-1' } },
      };
      filter.catch(exception, {
        switchToHttp: () => ({ getResponse: () => ({ headersSent: false, status }), getRequest: () => request }),
      } as ArgumentsHost);
      const [[body]] = json.mock.calls;
      const [[line, stack]] = log.mock.calls as [[string, string | undefined]];
      log.mockRestore();
      return { status, body, line, stack };
    };

    it('tells the person what to do with a reference, and keeps the cause in the log', () => {
      const { status, body, line, stack } = failWith(new TypeError("Cannot read properties of null (reading 'name')"));

      expect(status).toHaveBeenCalledWith(500);
      expect(body.reference).toMatch(/^[0-9A-F]{8}$/);
      expect(body).toMatchObject({
        statusCode: 500,
        error: 'Internal Server Error',
        message: unexpectedErrorMessage(body.reference as string),
      });
      expect(JSON.stringify(body)).not.toContain('TypeError');
      expect(JSON.stringify(body)).not.toContain('reading');
      expect(line).toBe(
        `[${body.reference as string}] GET /api/v1/parking-terminals (user user-1, organization org-1) failed: ` +
          "TypeError: Cannot read properties of null (reading 'name')",
      );
      expect(stack).toContain('TypeError');
    });

    it('gives every request its own reference', () => {
      const first = failWith(new Error('one')).body.reference;
      const second = failWith(new Error('two')).body.reference;

      expect(first).not.toBe(second);
    });

    it('treats a Prisma error nobody can act on as ours, and keeps a written 5xx message', () => {
      const raw = failWith(
        new Prisma.PrismaClientKnownRequestError('column "x" does not exist', { code: 'P2022', clientVersion: 'test' }),
      ).body;
      expect(raw.message).toBe(unexpectedErrorMessage(raw.reference as string));
      expect(JSON.stringify(raw)).not.toContain('column');

      const kit = failWith(new ServiceUnavailableException('Kit could not be reached. Try again in a moment.')).body;
      expect(kit).toMatchObject({ statusCode: 503, message: 'Kit could not be reached. Try again in a moment.' });
      expect(kit.reference).toMatch(/^[0-9A-F]{8}$/);
    });
  });

  it('words the Prisma refusals a person can act on, with no reference', () => {
    const json = jest.fn<void, [Record<string, unknown>]>();
    const status = jest.fn().mockReturnValue({ json });
    const filter = new HttpExceptionFilter();
    const refuse = (code: string) =>
      filter.catch(
        new Prisma.PrismaClientKnownRequestError('raw', { code, clientVersion: 'test' }),
        hostOf({ headersSent: false, status }, '/api/v1/x'),
      );

    refuse('P2002');
    refuse('P2025');
    refuse('P2003');

    expect(status.mock.calls.map(([code]) => code as number)).toEqual([409, 404, 400]);
    expect(json.mock.calls.map(([body]) => body.message)).toEqual([
      'This is already in use. Change it and try again.',
      'This record no longer exists. Reload the page and try again.',
      'This refers to a record that no longer exists, or one that other records still use. Reload the page and try again.',
    ]);
    expect(json.mock.calls.every(([body]) => !('reference' in body))).toBe(true);
  });

  it('writes an SSE error when the stream already started', () => {
    const write = jest.fn();
    const end = jest.fn();
    const filter = new HttpExceptionFilter();

    filter.catch(
      new ServiceUnavailableException('Kit could not be reached. Try again in a moment.'),
      hostOf(
        {
          headersSent: true,
          writableEnded: false,
          getHeader: () => 'text/event-stream; charset=utf-8',
          write,
          end,
        },
        '/api/v1/kit/conversations/stream',
      ),
    );

    expect(write).toHaveBeenCalledWith(
      'event: error\ndata: {"status":"error","message":"Kit could not be reached. Try again in a moment."}\n\n',
    );
    expect(end).toHaveBeenCalled();
  });
});
