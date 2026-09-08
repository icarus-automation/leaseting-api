import { IsDateString, IsOptional, IsUUID } from 'class-validator';

/**
 * The window and scope every gate-cash report is run under.
 *
 * One DTO for all three because they read the same floor and are meant to be
 * cross-checked against each other: a variance on a shift is explained by the
 * exits on it and the voids taken off it, and that only works if "September,
 * Basement Gate" means the same thing on each page.
 *
 * Dates are yyyy-MM-dd and are read as whole Manila days. The column each
 * report dates its rows by differs: a collected exit by `exitAt`, a till by
 * when it was declared, a void by when it was struck. That is the moment each
 * one actually happened.
 */
export class ParkingReportQueryDTO {
  /** Inclusive start. Defaults to the first of the current month. */
  @IsOptional()
  @IsDateString()
  from?: string;

  /** Inclusive end. Defaults to today. */
  @IsOptional()
  @IsDateString()
  to?: string;

  /** Narrows to the terminals standing at one property. */
  @IsOptional()
  @IsUUID()
  propertyId?: string;

  /**
   * Narrows to one gate. Combines with `propertyId` by intersection, so a
   * terminal at another property returns nothing rather than quietly widening
   * the report back out to that terminal's own property.
   */
  @IsOptional()
  @IsUUID()
  terminalId?: string;
}
