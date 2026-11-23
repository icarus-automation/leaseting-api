import { BadRequestException } from '@nestjs/common';
import { PaymentDestinationType, PaymentMethod } from '@prisma/client';

import { destinationResponse, paymentDestinationsServiceFor } from './payment-destinations.fixture';
import {
  assertPaymentMethodShape,
  checkDetailsOf,
  DESTINATION_FIELD_ERRORS,
  destinationFieldsFor,
  inferPassPaymentMethod,
  PAYMENT_METHOD_ERRORS,
} from './payment-method.rules';

describe('payment method rules', () => {
  describe('assertPaymentMethodShape', () => {
    it('accepts cash and check without a destination, and online with one', () => {
      expect(() => assertPaymentMethodShape({ method: PaymentMethod.CASH })).not.toThrow();
      expect(() =>
        assertPaymentMethodShape({ method: PaymentMethod.CHECK, checkNumber: '0012', checkBank: 'BPI' }),
      ).not.toThrow();
      expect(() => assertPaymentMethodShape({ method: PaymentMethod.ONLINE, destinationId: 'dest-1' })).not.toThrow();
    });

    it('rejects online without a destination', () => {
      expect(() => assertPaymentMethodShape({ method: PaymentMethod.ONLINE })).toThrow(
        new BadRequestException(PAYMENT_METHOD_ERRORS.onlineNeedsDestination),
      );
      expect(() => assertPaymentMethodShape({ method: PaymentMethod.ONLINE, destinationId: '' })).toThrow(
        PAYMENT_METHOD_ERRORS.onlineNeedsDestination,
      );
    });

    it.each([PaymentMethod.CASH, PaymentMethod.CHECK])('rejects a destination on %s', (method) => {
      expect(() => assertPaymentMethodShape({ method, destinationId: 'dest-1' })).toThrow(
        new BadRequestException(PAYMENT_METHOD_ERRORS.destinationOnlyOnline),
      );
    });

    it('rejects check details on cash and online', () => {
      expect(() => assertPaymentMethodShape({ method: PaymentMethod.CASH, checkBank: 'BPI' })).toThrow(
        new BadRequestException(PAYMENT_METHOD_ERRORS.checkDetailsOnlyCheck),
      );
      expect(() =>
        assertPaymentMethodShape({ method: PaymentMethod.ONLINE, destinationId: 'dest-1', checkNumber: '0012' }),
      ).toThrow(PAYMENT_METHOD_ERRORS.checkDetailsOnlyCheck);
    });

    it('ignores blank check details on other methods', () => {
      expect(() => assertPaymentMethodShape({ method: PaymentMethod.CASH, checkNumber: '  ', checkDate: '' })).not.toThrow();
    });
  });

  describe('checkDetailsOf', () => {
    it('keeps trimmed check details on a check, with blanks as null', () => {
      expect(
        checkDetailsOf({ method: PaymentMethod.CHECK, checkNumber: ' 0012 ', checkBank: '', checkDate: '2026-11-20' }),
      ).toEqual({ checkNumber: '0012', checkBank: null, checkDate: new Date('2026-11-20') });
    });

    it('keeps none on other methods', () => {
      expect(checkDetailsOf({ method: PaymentMethod.ONLINE, destinationId: 'dest-1' })).toEqual({
        checkNumber: null,
        checkBank: null,
        checkDate: null,
      });
    });
  });

  describe('inferPassPaymentMethod', () => {
    it('keeps an explicit method', () => {
      expect(inferPassPaymentMethod(PaymentMethod.CHECK, undefined)).toBe(PaymentMethod.CHECK);
    });

    it('reads an older terminal request: a destination is online, none is cash', () => {
      expect(inferPassPaymentMethod(undefined, 'dest-1')).toBe(PaymentMethod.ONLINE);
      expect(inferPassPaymentMethod(undefined, undefined)).toBe(PaymentMethod.CASH);
    });
  });

  describe('destinationFieldsFor', () => {
    it.each([PaymentDestinationType.BANK_TRANSFER, PaymentDestinationType.E_WALLET])(
      'keeps the account pair for %s and clears the crypto pair',
      (type) => {
        expect(
          destinationFieldsFor({
            type,
            accountName: ' Brickstone ',
            accountNumber: '0012',
            network: 'TRC20',
            walletAddress: 'T123',
          }),
        ).toEqual({ accountName: 'Brickstone', accountNumber: '0012', network: null, walletAddress: null });
      },
    );

    it('keeps the network and wallet for crypto and clears the account pair', () => {
      expect(
        destinationFieldsFor({
          type: PaymentDestinationType.CRYPTO,
          accountName: 'Brickstone',
          accountNumber: '0012',
          network: 'TRC20',
          walletAddress: ' TQ5n8Lxk ',
        }),
      ).toEqual({ accountName: null, accountNumber: null, network: 'TRC20', walletAddress: 'TQ5n8Lxk' });
    });

    it('rejects crypto without a network or a wallet address', () => {
      expect(() => destinationFieldsFor({ type: PaymentDestinationType.CRYPTO, walletAddress: 'T123' })).toThrow(
        new BadRequestException(DESTINATION_FIELD_ERRORS.cryptoRequired),
      );
      expect(() => destinationFieldsFor({ type: PaymentDestinationType.CRYPTO, network: 'TRC20', walletAddress: ' ' })).toThrow(
        DESTINATION_FIELD_ERRORS.cryptoRequired,
      );
    });

    it('rejects a bank or e-wallet without an account name and number', () => {
      expect(() => destinationFieldsFor({ type: PaymentDestinationType.E_WALLET, accountName: 'Brickstone' })).toThrow(
        new BadRequestException(DESTINATION_FIELD_ERRORS.accountRequired),
      );
    });
  });

  describe('PaymentDestinationsService.resolvePaymentMethod', () => {
    const effective = jest.fn();
    const destinations = paymentDestinationsServiceFor(effective);

    beforeEach(() => {
      effective.mockReset();
      effective.mockResolvedValue([destinationResponse({ id: 'dest-1' })]);
    });

    it('returns the destination an online payment went to', async () => {
      const resolved = await destinations.resolvePaymentMethod('prop-1', {
        method: PaymentMethod.ONLINE,
        destinationId: 'dest-1',
      });

      expect(effective).toHaveBeenCalledWith('prop-1');
      expect(resolved).toMatchObject({ method: PaymentMethod.ONLINE, destination: { id: 'dest-1' }, checkNumber: null });
    });

    it('rejects a destination the property does not offer, such as a disabled one', async () => {
      await expect(
        destinations.resolvePaymentMethod('prop-1', { method: PaymentMethod.ONLINE, destinationId: 'dest-disabled' }),
      ).rejects.toThrow(new BadRequestException(PAYMENT_METHOD_ERRORS.destinationUnavailable));
    });

    it('does not look destinations up for cash or check', async () => {
      const resolved = await destinations.resolvePaymentMethod('prop-1', {
        method: PaymentMethod.CHECK,
        checkNumber: '0012',
        checkBank: 'BPI',
        checkDate: '2026-11-20',
      });

      expect(effective).not.toHaveBeenCalled();
      expect(resolved).toEqual({
        method: PaymentMethod.CHECK,
        destination: null,
        checkNumber: '0012',
        checkBank: 'BPI',
        checkDate: new Date('2026-11-20'),
      });
    });

    it('rejects the shape before looking anything up', async () => {
      await expect(
        destinations.resolvePaymentMethod('prop-1', { method: PaymentMethod.CASH, destinationId: 'dest-1' }),
      ).rejects.toThrow(PAYMENT_METHOD_ERRORS.destinationOnlyOnline);
      expect(effective).not.toHaveBeenCalled();
    });
  });
});
