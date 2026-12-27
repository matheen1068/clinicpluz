import type { Receipt } from './billingApi';
import { formatPaise } from './billingMoney';
import { PaidStamp, PrintSheet, printDate, printDay, printTime, type Letterhead, type PrintedDoctor } from './PrintSheet';

export function receiptNumber(id: string): string { return id.slice(0, 8).toUpperCase(); }

/** The receipt's own clinic name is what was issued; the letterhead adds only contact details and logo. */
export default function BillingReceiptPrint({ receipt, letterhead, doctor }: { receipt: Receipt; letterhead: Letterhead | null; doctor?: PrintedDoctor }) {
  const clinic = { ...letterhead, displayName: receipt.clinic.displayName };
  return <PrintSheet className="billing-receipt-print" label="Issued synthetic paid receipt" clinic={clinic}
    title="Payment receipt" person={receipt.patient.fullName} reference={<>Receipt no: <strong>{receiptNumber(receipt.id)}</strong></>}
    notice="DEMO RECEIPT. NOT A TAX INVOICE." footer={<>Payments are entered by clinic staff. Full receipt ID: {receipt.id}</>}>
    <div className="sheet-meta">
      <p><strong>Patient</strong><span>{receipt.patient.fullName}</span></p>
      <p><strong>Visit date</strong><span>{printDate(receipt.clinicDate)}</span></p>
      <p><strong>Issued on</strong><span>{printTime(receipt.issuedAt)}</span></p>
      {doctor && <p><strong>Doctor</strong><span>{doctor.displayName}{doctor.registrationNumber && ` (Reg. No: ${doctor.registrationNumber})`}</span></p>}
    </div>
    <table className="sheet-table has-amount"><thead><tr><th scope="col">#</th><th scope="col">Description</th><th scope="col">Qty</th><th scope="col">Rate</th><th scope="col">Amount</th></tr></thead>
      <tbody>{receipt.charges.map((charge, index) => <tr key={charge.id}><td>{index + 1}</td><td>{charge.kind === 'consultation' ? <strong>Consultation fee</strong> : <><strong className="sheet-medicine">{charge.description}</strong><small>Pharmacy</small></>}</td><td>{charge.quantity} {charge.quantityUnit}</td><td>{formatPaise(charge.unitPricePaise)}</td><td>{formatPaise(charge.amountPaise)}</td></tr>)}</tbody></table>
    <div className="sheet-totals"><p><span>Total</span><strong>{formatPaise(receipt.totalPaise)}</strong></p>
      <p><span>Received</span><strong>{formatPaise(receipt.paidPaise)}</strong></p>
      <p className="is-grand"><span>Balance due</span><strong>{formatPaise(receipt.outstandingPaise)}</strong></p></div>
    <div className="sheet-paid"><div className="sheet-pay"><h3>Paid by</h3>{receipt.payments.map((payment) => <p key={payment.id}>{payment.method === 'upi' ? 'UPI' : `${payment.method[0].toUpperCase()}${payment.method.slice(1).replaceAll('_', ' ')}`}: <strong>{formatPaise(payment.amountPaise)}</strong> on {printTime(payment.recordedAt)}{payment.reference && `, ref ${payment.reference}`}</p>)}
      <p className="sheet-auto">Computer-generated receipt.</p></div>
      <PaidStamp clinic={clinic} date={printDay(receipt.issuedAt)} /></div>
  </PrintSheet>;
}
