import { greetingName } from './greeting-name.util';

describe('greetingName', () => {
  it.each([
    ['Ace Gabriel', 'Ace'],
    ['  Maria   Santos ', 'Maria'],
    ['Cher', 'Cher'],
    ['Leaseting Admin', 'Leaseting Admin'],
    ['Parking Supervisor', 'Parking Supervisor'],
    ['Front Desk', 'Front Desk'],
    ['Brickstone Leasing Office', 'Brickstone Leasing Office'],
  ])('greets %p as %p', (name, expected) => {
    expect(greetingName(name)).toBe(expected);
  });

  it('cuts a very long role name to its first word', () => {
    expect(greetingName('Brickstone Residences Property Management Team')).toBe('Brickstone');
  });

  it('greets nobody by an email address or a blank name', () => {
    expect(greetingName('admin@leaseting.com')).toBeNull();
    expect(greetingName('   ')).toBeNull();
    expect(greetingName(null)).toBeNull();
  });

  it('does not take a role word inside another word', () => {
    expect(greetingName('Teamo Ramos')).toBe('Teamo');
  });
});
