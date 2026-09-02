import { dateOnlyToday } from '../../../common/utils/date.util';
import { flagSchema, idSchema, resolveAsOf, scopeSchema } from './dataset.types';

describe('flagSchema', () => {
  it('reads a real boolean', () => {
    expect(flagSchema.parse(true)).toBe(true);
    expect(flagSchema.parse(false)).toBe(false);
  });

  it('reads the strings a model writes when it means a boolean', () => {
    expect(flagSchema.parse('true')).toBe(true);
    expect(flagSchema.parse('TRUE')).toBe(true);
  });

  it('reads "false" as false', () => {
    // The trap this schema exists for: z.coerce.boolean() reads the string
    // "false" as true, which turns "only tenants who owe something" into
    // "everyone" without failing anything the user could see.
    expect(flagSchema.parse('false')).toBe(false);
    expect(flagSchema.parse('False')).toBe(false);
  });

  it('leaves the filter off rather than guessing', () => {
    expect(flagSchema.parse(undefined)).toBeUndefined();
    expect(flagSchema.parse(42)).toBeUndefined();
    expect(flagSchema.parse({ yes: 1 })).toBeUndefined();
  });
});

describe('scopeSchema', () => {
  it('defaults to the live records', () => {
    expect(scopeSchema.parse(undefined)).toBe('active');
    expect(scopeSchema.parse('nonsense')).toBe('active');
  });

  it('honours a scope the planner did understand', () => {
    expect(scopeSchema.parse('archived')).toBe('archived');
  });
});

describe('idSchema', () => {
  it('drops anything that is not a real id', () => {
    // The planner has never seen a uuid, so anything here is invented, and an
    // invented id narrows a report to nothing without saying so.
    expect(idSchema.parse('the-sunrise-property')).toBeUndefined();
    expect(idSchema.parse('123')).toBeUndefined();
  });

  it('keeps one that is', () => {
    const id = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
    expect(idSchema.parse(id)).toBe(id);
  });
});

describe('resolveAsOf', () => {
  it('never dates a statement in the future', () => {
    // Clamped to the app's own today, which is the Manila calendar day rather
    // than whatever day it currently is in UTC.
    expect(resolveAsOf('2999-01-01')).toEqual(dateOnlyToday());
  });

  it('accepts a date that has happened', () => {
    expect(resolveAsOf('2026-07-05').toISOString()).toContain('2026-07-05');
  });
});
