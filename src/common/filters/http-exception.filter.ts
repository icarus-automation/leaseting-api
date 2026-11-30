import { randomBytes } from 'node:crypto';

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

import type { RequestWithSession } from '../../core/auth/access-context.service';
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
  /** On every 5xx: the code the server log carries next to the stack trace. */
  reference?: string;
  path: string;
  timestamp: string;
};

type NormalizedError = Pick<ErrorBody, 'message' | 'error' | 'code' | 'details' | 'pendingProof'> & { status: number };

const INTERNAL_ERROR = 'Internal Server Error';

/** What a person sees for a failure on our side. Nothing about the cause leaves the server. */
export const unexpectedErrorMessage = (reference: string): string =>
  `Something went wrong on our side. Try again, and if it keeps happening, report reference ${reference}.`;

/** Prisma refusals a person can act on. Every other Prisma error is a failure on our side. */
const PRISMA_REFUSALS: Record<string, Omit<NormalizedError, 'code'>> = {
  P2002: {
    status: HttpStatus.CONFLICT,
    message: 'This is already in use. Change it and try again.',
    error: 'Conflict',
  },
  P2025: {
    status: HttpStatus.NOT_FOUND,
    message: 'This record no longer exists. Reload the page and try again.',
    error: 'Not Found',
  },
  P2003: {
    status: HttpStatus.BAD_REQUEST,
    message: 'This refers to a record that no longer exists, or one that other records still use. Reload the page and try again.',
    error: 'Bad Request',
  },
};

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
    const request = ctx.getRequest<Request & RequestWithSession>();

    const normalized = this.normalize(exception);
    const { status, error, code, details, pendingProof } = normalized;
    const isFailure = status >= 500;
    const reference = newReference();
    const message = normalized.message ?? unexpectedErrorMessage(reference);

    if (isFailure) this.logFailure(exception, request, reference);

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
      ...(isFailure && { reference }),
      path: request.url,
      timestamp: new Date().toISOString(),
    };

    response.status(status).json(body);
  }

  /** One line a reference can be searched by, then the stack. */
  private logFailure(exception: unknown, request: Request & RequestWithSession, reference: string): void {
    const who = [
      request.session?.user?.id && `user ${request.session.user.id}`,
      request.session?.session?.activeOrganizationId && `organization ${request.session.session.activeOrganizationId}`,
    ].filter(Boolean);
    const cause = exception instanceof Error ? `${exception.name}: ${exception.message}` : String(exception);
    this.logger.error(
      `[${reference}] ${request.method} ${request.url}${who.length ? ` (${who.join(', ')})` : ''} failed: ${cause}`,
      exception instanceof Error ? exception.stack : undefined,
    );
  }

  /** `message: null` means a failure on our side, worded with its reference by the caller. */
  private normalize(exception: unknown): Omit<NormalizedError, 'message'> & { message: NormalizedError['message'] | null } {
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

    if (exception instanceof Prisma.PrismaClientKnownRequestError && PRISMA_REFUSALS[exception.code]) {
      return PRISMA_REFUSALS[exception.code];
    }

    if (exception instanceof Prisma.PrismaClientValidationError) {
      return {
        status: HttpStatus.BAD_REQUEST,
        message: 'Invalid request data',
        error: 'Bad Request',
      };
    }

    return { status: HttpStatus.INTERNAL_SERVER_ERROR, message: null, error: INTERNAL_ERROR };
  }
}

function newReference(): string {
  return randomBytes(4).toString('hex').toUpperCase();
}
