import { ArrayMaxSize, ArrayUnique, IsArray, IsUUID } from 'class-validator';

import { MAX_PROPERTY_LIMITS } from '../property-access';

export class SetPropertyAccessDTO {
  /** The only properties this person works with. `[]` gives every property. */
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(MAX_PROPERTY_LIMITS)
  @IsUUID('all', { each: true })
  propertyIds!: string[];
}
