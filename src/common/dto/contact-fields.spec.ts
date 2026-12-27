import { blankEmailToNull, blankToNull, CONTACT_PHONE_PATTERN } from './contact-fields';

describe('contact fields', () => {
  it.each(['+63 917 123 4567', '0917-123-4567', '(02) 8123 4567', '+63 (2) 8123-4567', '8123456'])(
    'accepts %s as a phone number',
    (phone) => expect(CONTACT_PHONE_PATTERN.test(phone)).toBe(true),
  );

  it.each(['call the desk', '12345', '((((((((', '+63 917 123 4567 ext 2', '1234567890123456', '0917;0917123'])(
    'refuses %s as a phone number',
    (phone) => expect(CONTACT_PHONE_PATTERN.test(phone)).toBe(false),
  );

  it('stores a blank field as null and an email in lowercase', () => {
    expect(blankToNull({ value: '  ' })).toBeNull();
    expect(blankToNull({ value: ' Mon to Sat ' })).toBe('Mon to Sat');
    expect(blankToNull({ value: undefined })).toBeUndefined();
    expect(blankEmailToNull({ value: ' Office@Example.com ' })).toBe('office@example.com');
  });
});
