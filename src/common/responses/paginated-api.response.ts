import { PaginationQueryDTO } from '../dto/pagination-query.dto';

export interface PaginatedResponse<T> {
  data: T[];
  meta: {
    total: number;
    page: number;
    limit: number;
    lastPage: number;
  };
}

/** Standard list envelope — every paginated service returns this shape. */
export function toPaginated<T>(data: T[], total: number, query: PaginationQueryDTO): PaginatedResponse<T> {
  return {
    data,
    meta: {
      total,
      page: query.page,
      limit: query.limit,
      lastPage: Math.max(1, Math.ceil(total / query.limit)),
    },
  };
}
