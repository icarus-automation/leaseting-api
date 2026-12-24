import { BillStatus, Prisma } from '@prisma/client';
import { z } from 'zod';

import { dateOnlyToday, manilaDay } from '../../../../common/utils/date.util';
import { passPaymentsWhere } from '../../../parking-overview/parking-collections.util';
import { fullName, paymentMethodWithDestination } from '../../../reports/report-format.util';
import { formatValue, toNumber } from '../dataset-format.util';
import { defineDataset } from '../dataset.types';
import { billEntity, tenantEntity, withEntities } from '../kit-entity';
import { manilaDateTime } from './parking-time.util';
import { PARKING_WINDOW_DOC, describeParkingWindow, parkingWindowParams, resolveParkingWindow } from './parking-window';

const ZERO = new Prisma.Decimal(0);

const params = z.object(parkingWindowParams);

/** Monthly pass payments paid in the window, newest first, with what was refunded on each. */
export const parkingPassPaymentsDataset = defineDataset({
  id: 'parking_pass_payments',
  permission: 'parking:view',
  title: 'Parking Pass Payments',
  summary:
    'Monthly parking pass payments, one row each: when it was paid, the pass holder and ' +
    'plate, the property, the months it covers, the amount, how it was paid, and any refund. ' +
    'Use for pass sales and renewals, "who paid for a parking pass", pass refunds.',
  paramsDoc: PARKING_WINDOW_DOC,
  params,
  columns: [
    { id: 'paidOn', header: 'Paid', kind: 'date' },
    { id: 'recordedAt', header: 'Recorded', kind: 'text', hint: 'when it was entered, later than Paid if backdated' },
    { id: 'holderName', header: 'Pass Holder', kind: 'text' },
    { id: 'plate', header: 'Plate', kind: 'text' },
    { id: 'propertyName', header: 'Property', kind: 'text' },
    { id: 'covers', header: 'Covers', kind: 'text', hint: 'the months this payment paid for' },
    { id: 'amount', header: 'Amount', kind: 'money' },
    { id: 'method', header: 'Paid By', kind: 'text' },
    { id: 'refunded', header: 'Refunded', kind: 'money' },
    { id: 'takenBy', header: 'Taken By', kind: 'text' },
  ],
  defaultColumns: ['paidOn', 'holderName', 'plate', 'covers', 'amount', 'method', 'refunded'],

  describe: (filters) => [
    'parking pass payments',
    ...describeParkingWindow(resolveParkingWindow(filters), filters.propertyId),
  ],

  async fetch({ client, propertyScope }, filters, limit) {
    const window = resolveParkingWindow(filters);
    const asOf = dateOnlyToday();
    const payments = await client.parkingPassPayment.findMany({
      where: { AND: [passPaymentsWhere(propertyScope, { propertyId: filters.propertyId }), { paidAt: window.range }] },
      orderBy: { paidAt: 'desc' },
      take: limit,
      select: {
        paidAt: true,
        createdAt: true,
        amount: true,
        periodStart: true,
        periodEnd: true,
        method: true,
        destinationName: true,
        takenBy: { select: { name: true } },
        refunds: { select: { amount: true } },
        bill: { select: { id: true, type: true, chargeName: true, dueDate: true, amount: true, status: true } },
        pass: {
          select: {
            holderName: true,
            plateDisplay: true,
            property: { select: { name: true } },
            lease: {
              select: {
                resident: { select: { id: true, firstName: true, lastName: true } },
                unit: { select: { unitNo: true } },
              },
            },
          },
        },
      },
    });

    return payments.map((payment) => {
      const { pass, bill } = payment;
      const refunded = payment.refunds.reduce((total, refund) => total.plus(refund.amount), ZERO);
      return withEntities(
        {
          paidOn: manilaDay(payment.paidAt),
          recordedAt: manilaDateTime(payment.createdAt),
          holderName: pass.holderName,
          plate: pass.plateDisplay,
          propertyName: pass.property.name,
          covers: `${formatValue(payment.periodStart, 'date')} to ${formatValue(payment.periodEnd, 'date')}`,
          amount: toNumber(payment.amount),
          method: paymentMethodWithDestination(payment.method, payment.destinationName),
          refunded: refunded.isZero() ? null : toNumber(refunded),
          takenBy: payment.takenBy.name,
        },
        [
          bill ? billEntity({ ...bill, paid: bill.status === BillStatus.PAID, asOf }) : null,
          pass.lease
            ? tenantEntity({
                id: pass.lease.resident.id,
                name: fullName(pass.lease.resident),
                unitNo: pass.lease.unit.unitNo,
              })
            : null,
        ],
      );
    });
  },
});
