import type { PrintablePrescription } from './consultationApi';
import type { FulfillmentDetail } from './billingApi';
import { formatPaise } from './billingMoney';
import { whenToTake } from './PrescriptionPrint';
import { Blank, PrintSheet, printDate, printTime } from './PrintSheet';

interface Props {
  prescription: PrintablePrescription;
  fulfillment: FulfillmentDetail;
}

export default function PharmacyHandoverPrint({ prescription, fulfillment }: Props) {
  const supplied = fulfillment.items.flatMap((item) => item.supplies.map((entry, index) => ({
    key: `${item.prescriptionIndex}:${index}`, name: item.name, strength: item.strength,
    order: prescription.medications[item.prescriptionIndex], ...entry,
  })));

  return <PrintSheet className="pharmacy-handover-print" label="Synthetic pharmacy handover record" clinic={prescription.clinic}
    title="Pharmacy supply slip" person={fulfillment.patient.fullName} reference={<>Date: <strong>{printDate(fulfillment.clinicDate)}</strong></>}
    notice="DEMO COPY. NOT A PAID RECEIPT. NOT A TAX INVOICE." footer="Shows medicines recorded as supplied by the pharmacy. Reception records payment and issues the receipt.">
    <div className="sheet-meta">
      <p><strong>Patient</strong><span>{fulfillment.patient.fullName}</span></p>
      <p><strong>Prescribed by</strong><span>{prescription.doctor.displayName}</span></p>
      <Blank label="Address" /><Blank label="Drug licence" />
    </div>
    {supplied.length === 0 ? <p>No medicine supply has been recorded for this visit.</p> : <table className="sheet-table has-amount">
      <thead><tr><th scope="col">#</th><th scope="col">Medicine</th><th scope="col">Supplied</th><th scope="col">Maker, batch, expiry</th><th scope="col">Amount</th></tr></thead>
      <tbody>{supplied.map((item, index) => <tr key={item.key}><td>{index + 1}</td>
        <td><strong className="sheet-medicine">{item.name}</strong>{item.strength && <strong> {item.strength}</strong>}{item.order && <small>Prescribed: {item.order.dose}, {whenToTake(item.order)}, duration {item.order.duration}</small>}</td>
        <td>{item.quantity} {item.quantityUnit}<small>{printTime(item.recordedAt)}</small></td><td className="sheet-fill" /><td>{formatPaise(item.amountPaise)}</td></tr>)}</tbody>
    </table>}
    <div className="sheet-totals"><p className="is-grand"><span>Medicine charges</span><strong>{formatPaise(fulfillment.episode.pharmacyTotalPaise)}</strong></p></div>
    <div className="sheet-sign"><div><p className="sheet-line">Pharmacist’s signature</p><Blank label="Reg. No." /></div></div>
  </PrintSheet>;
}
