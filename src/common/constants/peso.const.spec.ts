import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { BillType } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { CreateBillDTO } from '../../modules/bills/dto/create-bill.dto';
import { CreatePaymentDTO } from '../../modules/bills/dto/create-payment.dto';
import { CreateChargeItemDTO } from '../../modules/charge-items/dto/create-charge-item.dto';
import { CreateLeaseDTO } from '../../modules/leases/dto/create-lease.dto';
import { MoveInPaymentStepDTO, OneTimeChargeDTO } from '../../modules/onboardings/dto/onboarding-step.dto';
import { SellUnitDTO } from '../../modules/ownerships/dto/sell-unit.dto';
import { ReplaceParkingPassPricesDTO } from '../../modules/parking-passes/dto/replace-parking-pass-prices.dto';
import { CreatePaymentSubmissionDTO } from '../../modules/payment-submissions/dto/create-payment-submission.dto';
import { CreateUnitDTO } from '../../modules/properties/dto/create-unit.dto';
import { MAX_PESO_AMOUNT } from './peso.const';

/** The pasted amount from QA: ₱500,000,000,000. */
const TOO_MUCH = 500_000_000_000;

/** The constraints class-validator reports for `path` (dots walk nested objects and arrays). */
async function constraintsAt(dto: new () => object, payload: Record<string, unknown>, path: string): Promise<string[]> {
  const errors = await validate(plainToInstance(dto, payload));
  let level = errors;
  let found: (typeof errors)[number] | undefined;
  for (const part of path.split('.')) {
    found = level.find((error) => error.property === part);
    level = found?.children ?? [];
  }
  return Object.keys(found?.constraints ?? {});
}

describe('peso cap', () => {
  it('is ₱99,999,999.99', () => {
    expect(MAX_PESO_AMOUNT).toBe(99_999_999.99);
  });

  it.each([
    ['a bill', CreateBillDTO, { amount: TOO_MUCH }, 'amount'],
    ['a payment', CreatePaymentDTO, { amount: TOO_MUCH }, 'amount'],
    ['a charge item default', CreateChargeItemDTO, { defaultAmount: TOO_MUCH }, 'defaultAmount'],
    ['a lease rent', CreateLeaseDTO, { monthlyRent: TOO_MUCH }, 'monthlyRent'],
    ['a one-time charge', OneTimeChargeDTO, { amount: TOO_MUCH }, 'amount'],
    ['a move-in one-time amount', MoveInPaymentStepDTO, { oneTimeAmounts: [100, TOO_MUCH] }, 'oneTimeAmounts'],
    ['a unit sale price', SellUnitDTO, { price: TOO_MUCH }, 'price'],
    ['a pass price', ReplaceParkingPassPricesDTO, { graceDays: 0, prices: [{ amount: TOO_MUCH }] }, 'prices.0.amount'],
    ['a Residence Care proof', CreatePaymentSubmissionDTO, { amount: TOO_MUCH }, 'amount'],
    ['a unit rent', CreateUnitDTO, { monthlyRent: TOO_MUCH }, 'monthlyRent'],
  ])('refuses more than the cap on %s', async (_label, dto, payload, path) => {
    expect(await constraintsAt(dto, payload, path)).toContain('max');
  });

  it('accepts the cap itself', async () => {
    expect(await constraintsAt(CreateBillDTO, { amount: MAX_PESO_AMOUNT }, 'amount')).not.toContain('max');
  });

  it('answers 400 and names the cap', async () => {
    const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
    const body = { type: BillType.OTHER, amount: TOO_MUCH, dueDate: '2026-12-01' };

    const refusal: unknown = await pipe.transform(body, { type: 'body', metatype: CreateBillDTO }).catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(BadRequestException);
    expect((refusal as BadRequestException).getResponse()).toMatchObject({
      message: ['amount must not be more than ₱99,999,999.99'],
    });
  });
});
