import { IsOptional, IsUUID } from 'class-validator';

/**
 * The property (and optionally the one terminal) an Overview read is scoped to.
 * Both narrow through the terminal relation, since a terminal is what binds a
 * stay or a shift to a property.
 */
export class ParkingOverviewScopeDTO {
  @IsOptional()
  @IsUUID()
  propertyId?: string;

  @IsOptional()
  @IsUUID()
  terminalId?: string;
}
