import { IsIn, IsString, Length } from 'class-validator';

import { GRID_IDS } from '../query/grid-query.types';
import type { GridId } from '../query/grid-query.types';

/**
 * One sentence typed over one table.
 *
 * The length cap is short on purpose: this is a filter bar, not a chat box,
 * and anything longer is a question for Kit rather than a narrowing of a grid.
 */
export class GridQueryDTO {
  @IsIn(GRID_IDS)
  grid!: GridId;

  @IsString()
  @Length(1, 200)
  text!: string;
}
