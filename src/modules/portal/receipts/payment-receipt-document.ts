import type { Content, TDocumentDefinitions } from 'pdfmake/interfaces';

import { formatDateOnly, formatPeso, paymentMethodLabel } from '../../../core/email/email-format';
import { BORDER, INK, MUTED, PRIMARY, TINT } from '../../kit/documents/render-theme.const';
import type { PortalPaymentDetailResponse } from '../portal.service';

const PAGE_MARGIN = 36;
const A5_WIDTH = 419.53;
const CONTENT_WIDTH = A5_WIDTH - PAGE_MARGIN * 2;

export type ReceiptPayment = Pick<
  PortalPaymentDetailResponse,
  'acknowledgementNo' | 'amount' | 'paidOn' | 'method' | 'referenceNo' | 'checkNumber' | 'checkBank' | 'destination' | 'bill' | 'receipt'
>;

/** The receipt's lines, in order. A line with nothing to say is left out. */
export function receiptLines(payment: ReceiptPayment): { label: string; value: string }[] {
  const { receipt } = payment;
  const residence = [receipt.propertyName, receipt.unitNo && `Unit ${receipt.unitNo}`].filter(Boolean).join(' · ');
  const check = [payment.checkNumber, payment.checkBank].filter(Boolean).join(' · ');
  const lines: [string, string | null | undefined][] = [
    ['Received from', receipt.receivedFrom],
    ['Residence', residence],
    ['Payment for', payment.bill.isDeposit ? `${receipt.paidFor} (refundable deposit)` : receipt.paidFor],
    ['Date paid', formatDateOnly(payment.paidOn)],
    ['Method', paymentMethodLabel(payment.method)],
    ['Paid to', payment.destination?.displayName],
    ['Check', check],
    ['Reference no.', payment.referenceNo],
  ];
  return lines.flatMap(([label, value]) => (value?.trim() ? [{ label, value: value.trim() }] : []));
}

/** One A5 page: who received it, the amount, and what it paid. */
export function paymentReceiptDefinition(payment: ReceiptPayment): TDocumentDefinitions {
  const { organization } = payment.receipt;
  return {
    pageSize: 'A5',
    pageMargins: [PAGE_MARGIN, PAGE_MARGIN, PAGE_MARGIN, PAGE_MARGIN],
    defaultStyle: { font: 'Roboto', fontSize: 10, color: INK },
    info: {
      title: `Acknowledgement receipt ${payment.acknowledgementNo}`,
      author: organization.name,
      creator: 'Leaseting',
    },
    content: [
      { text: organization.name, fontSize: 14, bold: true, color: PRIMARY },
      ...organizationLines(payment.receipt.organization),
      rule(PRIMARY, 1.2, [0, 10, 0, 18]),
      { text: 'Acknowledgement receipt', fontSize: 17, bold: true },
      { text: payment.acknowledgementNo, fontSize: 11, color: MUTED, margin: [0, 3, 0, 16] },
      amountBox(formatPeso(payment.amount)),
      {
        margin: [0, 16, 0, 0],
        table: {
          widths: [96, '*'],
          body: receiptLines(payment).map(({ label, value }) => [{ text: label, color: MUTED }, { text: value }]),
        },
        layout: {
          hLineWidth: (index, node) => (index === 0 || index === node.table.body.length ? 0 : 0.5),
          vLineWidth: () => 0,
          hLineColor: () => BORDER,
          paddingLeft: () => 0,
          paddingRight: () => 0,
          paddingTop: () => 7,
          paddingBottom: () => 7,
        },
      },
      {
        text: `Payment confirmed by ${organization.name}. This is an acknowledgement of payment, not a tax invoice.`,
        fontSize: 8.5,
        color: MUTED,
        lineHeight: 1.3,
        margin: [0, 18, 0, 0],
      },
    ],
  };
}

function organizationLines(organization: ReceiptPayment['receipt']['organization']): Content[] {
  const address = [organization.addressLine, organization.city].filter(Boolean).join(', ');
  const contact = [organization.contactPhone, organization.contactEmail].filter(Boolean).join(' · ');
  return [address, contact]
    .filter(Boolean)
    .map((text) => ({ text, fontSize: 8.5, color: MUTED, margin: [0, 2, 0, 0] }));
}

function amountBox(amount: string): Content {
  return {
    table: {
      widths: ['*'],
      body: [
        [
          {
            stack: [
              { text: 'Amount received', fontSize: 9, color: MUTED },
              { text: amount, fontSize: 22, bold: true, margin: [0, 3, 0, 0] },
            ],
          },
        ],
      ],
    },
    layout: {
      hLineWidth: () => 0,
      vLineWidth: () => 0,
      fillColor: () => TINT,
      paddingLeft: () => 14,
      paddingRight: () => 14,
      paddingTop: () => 12,
      paddingBottom: () => 12,
    },
  };
}

function rule(lineColor: string, lineWidth: number, margin: [number, number, number, number]): Content {
  return { margin, canvas: [{ type: 'line', x1: 0, y1: 0, x2: CONTENT_WIDTH, y2: 0, lineWidth, lineColor }] };
}
