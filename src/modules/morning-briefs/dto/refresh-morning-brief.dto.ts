import { IsUUID } from 'class-validator';

export class RefreshMorningBriefDTO {
  @IsUUID()
  propertyId!: string;
}
