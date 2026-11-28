import { BadRequestException, ValidationPipe } from '@nestjs/common';

import { AcceptInvitationDTO } from '../../modules/members/dto/accept-invitation.dto';
import { CreateResidentDTO } from '../../modules/residents/dto/create-resident.dto';
import { UpdateResidentDTO } from '../../modules/residents/dto/update-resident.dto';
import { normalizePersonName } from './person-name.util';

describe('normalizePersonName', () => {
  it('capitalizes each word of a name typed all in lowercase or all in caps', () => {
    expect(normalizePersonName('andrei balboa')).toBe('Andrei Balboa');
    expect(normalizePersonName('ANDREI BALBOA')).toBe('Andrei Balboa');
  });

  it('trims and collapses repeated spaces', () => {
    expect(normalizePersonName('  andrei   balboa ')).toBe('Andrei Balboa');
    expect(normalizePersonName('Mark \t Anthony')).toBe('Mark Anthony');
  });

  it('keeps a mixed-case name as typed', () => {
    expect(normalizePersonName('McArthur')).toBe('McArthur');
    expect(normalizePersonName('dela Cruz')).toBe('dela Cruz');
    expect(normalizePersonName('  dela  Cruz ')).toBe('dela Cruz');
  });

  it('starts a word after a hyphen or an apostrophe', () => {
    expect(normalizePersonName('mary-jane o’neil')).toBe('Mary-Jane O’Neil');
    expect(normalizePersonName("D'ANGELO")).toBe("D'Angelo");
  });

  it('handles letters outside ASCII', () => {
    expect(normalizePersonName('ÑOÑO PEÑA')).toBe('Ñoño Peña');
  });

  it('leaves text with no letters alone, and blank as blank', () => {
    expect(normalizePersonName(' 123 ')).toBe('123');
    expect(normalizePersonName('   ')).toBe('');
  });
});

describe('names on the way in', () => {
  const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
  const parse = <T>(metatype: new () => T, body: Record<string, unknown>): Promise<T> =>
    pipe.transform(body, { type: 'body', metatype }) as Promise<T>;

  it('stores a new tenant’s name normalized', async () => {
    const body = await parse(CreateResidentDTO, { firstName: 'andrei  ', lastName: 'BALBOA', contactNo: '09171234567' });
    expect(body).toMatchObject({ firstName: 'Andrei', lastName: 'Balboa' });
  });

  it('normalizes an edited name, and keeps mixed case', async () => {
    const body = await parse(UpdateResidentDTO, { firstName: 'Juan  Carlos', lastName: 'dela Cruz' });
    expect(body).toMatchObject({ firstName: 'Juan Carlos', lastName: 'dela Cruz' });
  });

  it('refuses a name that is only spaces', async () => {
    await expect(
      parse(CreateResidentDTO, { firstName: '   ', lastName: 'Balboa', contactNo: '09171234567' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('normalizes the name a new staff member signs up with', async () => {
    const body = await parse(AcceptInvitationDTO, { token: 'invite.token', name: 'andrei balboa', password: 'secret-123' });
    expect(body.name).toBe('Andrei Balboa');
  });
});
