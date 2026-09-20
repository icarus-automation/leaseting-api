import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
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
