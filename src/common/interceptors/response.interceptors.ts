import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import type { Response } from 'express';
import { map, Observable } from 'rxjs';

import { ApiResponse } from '../responses/api.response';
import { shouldWrapApiEnvelope } from './response-envelope';

@Injectable()
export class ResponseInterceptor<T> implements NestInterceptor<T, ApiResponse<T> | T> {
  intercept(context: ExecutionContext, next: CallHandler<T>): Observable<ApiResponse<T> | T> {
    const res = context.switchToHttp().getResponse<Response>();
    const { statusCode } = res;

    return next.handle().pipe(
      map((data) => {
        if (!shouldWrapApiEnvelope(res, data)) return data;
        return {
          statusCode,
          message: 'Success',
          data,
        };
      }),
    );
  }
}
