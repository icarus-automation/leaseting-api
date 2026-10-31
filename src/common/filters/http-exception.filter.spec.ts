import { ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { ArgumentsHost } from '@nestjs/common';

import { HttpExceptionFilter } from './http-exception.filter';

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
