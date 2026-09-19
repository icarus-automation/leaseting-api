import { IsIn, IsString, Length } from 'class-validator';

import { GRID_IDS } from './grid-query.types';
import type { GridId } from './grid-query.types';

export class GridQueryDTO {
  @IsIn(GRID_IDS)
  grid!: GridId;

  @IsString()
  @Length(1, 200)
  text!: string;
}
