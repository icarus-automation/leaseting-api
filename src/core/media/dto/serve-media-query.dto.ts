import { IsIn, IsOptional, IsString } from 'class-validator';

import { PUBLIC_IMAGE_VARIANTS, type PublicImageVariant } from '../media-registry';

export class ServeMediaQueryDTO {
  @IsOptional()
  @IsIn(PUBLIC_IMAGE_VARIANTS)
  v?: PublicImageVariant;

  @IsOptional()
  @IsString()
  r?: string;
}
