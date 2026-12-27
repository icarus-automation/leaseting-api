import { renderPdfDefinition } from '../../../common/pdf/pdf-engine';
import { paymentReceiptDefinition, type ReceiptPayment } from './payment-receipt-document';

export async function renderPaymentReceipt(payment: ReceiptPayment): Promise<Buffer> {
  return renderPdfDefinition(paymentReceiptDefinition(payment));
}
