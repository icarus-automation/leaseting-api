import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Request, Response } from 'express';

import { isSseResponse, writeSse } from '../http/sse';

type ErrorBody = {
  statusCode: number;
  message: string | string[];
  error: string;
  /** Machine-readable reason, when the exception names one, e.g. `ROLE_IN_USE`. */
  code?: string;
  /** Facts about the refusal the client can act on, e.g. `{ memberCount: 3 }`. */
  details?: Record<string, unknown>;
  /** A Residence Care proof that is still awaiting review. */
  pendingProof?: { id: string; amount: string; paidOn: string };
  path: string;
  timestamp: string;
};

type NormalizedError = Pick<ErrorBody, 'message' | 'error' | 'code' | 'details' | 'pendingProof'> & { status: number };

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function isPendingProof(value: unknown): value is { id: string; amount: string; paidOn: string } {
  if (!isPlainObject(value)) return false;
  return typeof value.id === 'string' && typeof value.amount === 'string' && typeof value.paidOn === 'string';
}

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const { status, message, error, code, details, pendingProof } = this.normalize(exception);

    if (status >= 500) this.logger.error(exception);

    if (response.headersSent) {
      if (isSseResponse(response) && !response.writableEnded) {
        writeSse(response, 'error', {
          status: 'error',
          message: Array.isArray(message) ? message.join(', ') : message,
        });
        response.end();
      }
      return;
    }

    const body: ErrorBody = {
      statusCode: status,
      message,
      error,
      ...(code !== undefined && { code }),
      ...(details !== undefined && { details }),
      ...(pendingProof !== undefined && { pendingProof }),
      path: request.url,
      timestamp: new Date().toISOString(),
    };

    response.status(status).json(body);
  }

  private normalize(exception: unknown): NormalizedError {
    if (exception instanceof HttpException) {
      const res = exception.getResponse();
      const status = exception.getStatus();

      if (typeof res === 'string') {
        return { status, message: res, error: exception.name };
      }

      const body = res as {
        message?: string | string[];
        error?: string;
        code?: unknown;
        details?: unknown;
        pendingProof?: unknown;
      };
      return {
        status,
        message: body.message ?? exception.message,
        error: body.error ?? exception.name,
        ...(typeof body.code === 'string' && { code: body.code }),
        ...(isPlainObject(body.details) && { details: body.details }),
        ...(isPendingProof(body.pendingProof) && { pendingProof: body.pendingProof }),
      };
    }

    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      return this.fromPrisma(exception);
    }

    if (exception instanceof Prisma.PrismaClientValidationError) {
      return {
        status: HttpStatus.BAD_REQUEST,
        message: 'Invalid request data',
        error: 'Bad Request',
      };
    }

    if (exception instanceof Prisma.PrismaClientUnknownRequestError) {
      return {
        status: HttpStatus.INTERNAL_SERVER_ERROR,
        message: 'Could not complete this request. Try again.',
        error: 'Internal Server Error',
      };
    }

    return {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      message: 'Internal server error',
      error:
        exception instanceof Error ? exception.name : 'Internal Server Error',
    };
  }

  private fromPrisma(e: Prisma.PrismaClientKnownRequestError) {
    switch (e.code) {
      case 'P2002':
        return {
          status: HttpStatus.CONFLICT,
          message: 'Unique constraint violation',
          error: 'Conflict',
        };
      case 'P2025':
        return {
          status: HttpStatus.NOT_FOUND,
          message: 'Record not found',
          error: 'Not Found',
        };
      case 'P2003':
        return {
          status: HttpStatus.BAD_REQUEST,
          message: 'Foreign key constraint failed',
          error: 'Bad Request',
        };
      case 'P2010':
        return {
          status: HttpStatus.INTERNAL_SERVER_ERROR,
          message: 'Could not complete this request. Try again.',
          error: 'Internal Server Error',
        };
      default:
        return {
          status: HttpStatus.INTERNAL_SERVER_ERROR,
          message: 'Could not complete this request. Try again.',
          error: 'Internal Server Error',
        };
    }
  }
}
