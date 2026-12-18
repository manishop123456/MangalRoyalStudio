import crypto from 'node:crypto';
import PDFDocument from 'pdfkit';

/**
 * The tax-invoice PDF attached to a courier booking, served through a short-lived signed link instead of a
 * permanent public URL: /api/public/sequel/invoice/<orderId>.pdf?exp=<unix seconds>&sig=<hmac>.
 * The link only proves "an admin booked a shipment for this order in the last few hours"; it carries no account access.
 */

export const INVOICE_LINK_TTL_SECONDS = 12 * 3600;

const sign = (secret: string, orderId: string, exp: number): string =>
  crypto.createHmac('sha256', `sequel-invoice-link|${secret}`).update(`${orderId}|${exp}`).digest('base64url');

export function signInvoiceLink(secret: string, orderId: string, nowMs: number = Date.now()): { exp: number; sig: string } {
  const exp = Math.floor(nowMs / 1000) + INVOICE_LINK_TTL_SECONDS;
  return { exp, sig: sign(secret, orderId, exp) };
}

export function verifyInvoiceLink(secret: string, orderId: string, exp: unknown, sig: unknown, nowMs: number = Date.now()): boolean {
  const expNum = Number(exp);
  if (!Number.isInteger(expNum) || typeof sig !== 'string' || sig.length < 20) return false;
  if (expNum * 1000 < nowMs) return false;
  const expected = Buffer.from(sign(secret, orderId, expNum));
  const given = Buffer.from(sig);
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}

export function invoiceLinkUrl(origin: string, secret: string, orderId: string, nowMs: number = Date.now()): string {
  const { exp, sig } = signInvoiceLink(secret, orderId, nowMs);
  return `${origin}/api/v1/public/sequel/invoice/${encodeURIComponent(orderId)}.pdf?exp=${exp}&sig=${sig}`;
}

export interface InvoicePdfData {
  invoiceNumber: string;
  issuedAt: string;
  seller: { legalName: string; brandName: string; gstin: string; registeredAddress: string; state: string; hsnCode: string };
  buyer: { name: string; email: string; phone: string; addressLines: string[] };
  lines: Array<{ sku: string; title: string; quantity: number; amountInr: string; purity?: string }>;
  taxableValueInr: string;
  gstRatePercent: string;
  totalGstInr: string;
  grandTotalInr: string;
  orderNumber: string;
}

const inr = (v: string) => `Rs ${Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function renderInvoicePdf(data: InvoicePdfData): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: `Tax invoice ${data.invoiceNumber}`, Author: data.seller.brandName } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.fontSize(18).text(data.seller.brandName, { continued: false });
    doc.fontSize(9).fillColor('#555555');
    doc.text(data.seller.legalName);
    doc.text(data.seller.registeredAddress);
    doc.text(`GSTIN: ${data.seller.gstin}   State: ${data.seller.state}   HSN: ${data.seller.hsnCode}`);
    doc.moveDown(1).fillColor('#000000').fontSize(14).text('TAX INVOICE');
    doc.fontSize(10);
    doc.text(`Invoice no: ${data.invoiceNumber}`);
    doc.text(`Order no: ${data.orderNumber}`);
    doc.text(`Date: ${data.issuedAt.slice(0, 10)}`);
    doc.moveDown(0.8).fontSize(10).text('Bill to / Ship to', { underline: true });
    doc.text(data.buyer.name);
    for (const line of data.buyer.addressLines) doc.text(line);
    doc.text(`${data.buyer.phone}  ${data.buyer.email}`);

    doc.moveDown(1);
    const startY = doc.y;
    doc.font('Helvetica-Bold');
    doc.text('Item', 48, startY, { width: 300 });
    doc.text('Qty', 350, startY, { width: 40 });
    doc.text('Amount', 400, startY, { width: 147, align: 'right' });
    doc.font('Helvetica').moveTo(48, doc.y + 2).lineTo(547, doc.y + 2).stroke();
    doc.moveDown(0.5);
    for (const l of data.lines) {
      const y = doc.y;
      doc.text(`${l.title}${l.purity ? ` (${l.purity})` : ''}\nSKU ${l.sku}`, 48, y, { width: 300 });
      const after = doc.y;
      doc.text(String(l.quantity), 350, y, { width: 40 });
      doc.text(inr(l.amountInr), 400, y, { width: 147, align: 'right' });
      doc.y = after + 4;
    }
    doc.moveTo(48, doc.y).lineTo(547, doc.y).stroke();
    doc.moveDown(0.6);
    const row = (label: string, value: string, bold = false) => {
      const y = doc.y;
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').text(label, 300, y, { width: 150 }).text(value, 400, y, { width: 147, align: 'right' });
      doc.moveDown(0.3);
    };
    row('Taxable value', inr(data.taxableValueInr));
    row(`GST @ ${data.gstRatePercent}`, inr(data.totalGstInr));
    row('Total (incl. GST)', inr(data.grandTotalInr), true);
    doc.font('Helvetica').fontSize(8).fillColor('#555555').moveDown(2).text('Prepaid order (paid online). Insured delivery by Sequel 24/7 Secure. This is a computer-generated invoice.', 48);
    doc.end();
  });
}
