import { IsUUID, Matches } from 'class-validator';

/** The 4-byte UID of a MIFARE Classic card: 8 uppercase hex characters, first byte first. */
const CARD_UID_PATTERN = /^[0-9A-F]{8}$/;
const CARD_UID_MESSAGE = 'This is not a pass card.';

export class LinkParkingPassCardDTO {
  @Matches(CARD_UID_PATTERN, { message: CARD_UID_MESSAGE })
  cardUid!: string;
}

export class CheckParkingPassCardDTO extends LinkParkingPassCardDTO {
  @IsUUID()
  propertyId!: string;
}
