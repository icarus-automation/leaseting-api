import { BadRequestException } from '@nestjs/common';
import { PaymentMethod, Prisma } from '@prisma/client';

import { EXIT_PAYMENT_ERRORS, changeFor, resolveExitPayment } from './parking-exit-payment.util';

const decimal = (value: string) => new Prisma.Decimal(value);

describe('resolveExitPayment', () => {
  it('reads a build that sends no method as cash', () => {
    expect(resolveExitPayment({})).toEqual({
      method: PaymentMethod.CASH,
      destinationId: null,
      referenceLast4: null,
      reference: null,
    });
  });

  it('keeps a non-cash payment with its destination and the last 4 in capitals', () => {
    expect(
      resolveExitPayment({
        method: PaymentMethod.ONLINE,
        destinationId: 'dest-1',
        referenceLast4: ' x7k2 ',
        reference: ' 5011-2233-X7K2 ',
      }),
    ).toEqual({ method: PaymentMethod.ONLINE, destinationId: 'dest-1', referenceLast4: 'X7K2', reference: '5011-2233-X7K2' });
  });

  it('treats a blank full reference as none', () => {
    expect(
      resolveExitPayment({ method: PaymentMethod.ONLINE, destinationId: 'dest-1', referenceLast4: '4821', reference: '  ' }),
    ).toMatchObject({ reference: null });
  });

  it.each([
    ['no destination', { referenceLast4: '4821' }, EXIT_PAYMENT_ERRORS.destinationRequired],
    ['a blank destination', { destinationId: ' ', referenceLast4: '4821' }, EXIT_PAYMENT_ERRORS.destinationRequired],
    ['no last 4', { destinationId: 'dest-1' }, EXIT_PAYMENT_ERRORS.last4Required],
    ['a blank last 4', { destinationId: 'dest-1', referenceLast4: '    ' }, EXIT_PAYMENT_ERRORS.last4Required],
    ['3 characters', { destinationId: 'dest-1', referenceLast4: '482' }, EXIT_PAYMENT_ERRORS.last4Shape],
    ['punctuation', { destinationId: 'dest-1', referenceLast4: '48-1' }, EXIT_PAYMENT_ERRORS.last4Shape],
    [
      'a full reference ending otherwise',
      { destinationId: 'dest-1', referenceLast4: '4821', reference: '9000 1234' },
      EXIT_PAYMENT_ERRORS.referenceMismatch,
    ],
  ])('refuses a non-cash payment with %s', (_case, input, message) => {
    expect(() => resolveExitPayment({ method: PaymentMethod.ONLINE, ...input })).toThrow(new BadRequestException(message));
  });

  it.each([
    ['a destination', { destinationId: 'dest-1' }],
    ['the last 4', { referenceLast4: '4821' }],
    ['a reference', { reference: '900012344821' }],
  ])('refuses cash that carries %s', (_case, input) => {
    expect(() => resolveExitPayment({ method: PaymentMethod.CASH, ...input })).toThrow(EXIT_PAYMENT_ERRORS.cashTakesNoDetails);
  });
});

describe('changeFor', () => {
  it('gives cash change and refuses a short tender', () => {
    expect(changeFor(PaymentMethod.CASH, decimal('150'), decimal('200')).toFixed(2)).toBe('50.00');
    expect(changeFor(PaymentMethod.CASH, decimal('0'), decimal('0')).toFixed(2)).toBe('0.00');
    expect(() => changeFor(PaymentMethod.CASH, decimal('150'), decimal('100'))).toThrow(
      'Cash tendered is less than the 150.00 fee',
    );
  });

  it('records a non-cash payment at exactly the fee, with no change', () => {
    expect(changeFor(PaymentMethod.ONLINE, decimal('150'), decimal('150.00')).toFixed(2)).toBe('0.00');
    expect(() => changeFor(PaymentMethod.ONLINE, decimal('200'), decimal('150'))).toThrow('The fee is now 200.00');
    expect(() => changeFor(PaymentMethod.ONLINE, decimal('150'), decimal('200'))).toThrow('The fee is now 150.00');
  });

  it('refuses a non-cash payment when there is nothing to collect', () => {
    expect(() => changeFor(PaymentMethod.ONLINE, decimal('0'), decimal('0'))).toThrow(EXIT_PAYMENT_ERRORS.nothingToCollect);
  });
});
