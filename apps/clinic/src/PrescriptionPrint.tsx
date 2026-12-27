import type { FollowUp, Medication, PrintablePrescription } from './consultationApi';
import { medicationTimingText } from './medicationDirections';
import { formatDay } from './FollowUpPlan';
import { Blank, PrintSheet, printDate, printTime } from './PrintSheet';

export function whenToTake(medicine: Medication): string {
  return medicationTimingText(medicine).replace(/^Custom frequency: /, '');
}

export function PrescribedMedicines({ medications }: { medications: Medication[] }) {
  return <>
    <p className="sheet-rx" aria-label="Medicines">℞</p>
    <table className="sheet-table"><thead><tr><th scope="col">#</th><th scope="col">Medicine</th><th scope="col">Dose</th><th scope="col">When to take</th><th scope="col">Duration</th><th scope="col">Total qty</th></tr></thead>
      <tbody>{medications.map((medicine, index) => <tr key={index}>
        <td>{index + 1}</td>
        <td><strong className="sheet-medicine">{medicine.name}</strong>{medicine.strength && <strong> {medicine.strength}</strong>}<small>Route: {medicine.route}</small><small>Instructions: {medicine.instructions}</small></td>
        <td>{medicine.dose}</td><td>{whenToTake(medicine)}</td><td>{medicine.duration}</td><td className="sheet-fill" />
      </tr>)}</tbody></table>
  </>;
}
export function NextVisit({ followUp }: { followUp: FollowUp }) {
  return <div className="sheet-next"><h3>Next visit: {formatDay(followUp.date)}</h3>{followUp.purpose && <p><strong>Purpose:</strong> {followUp.purpose}</p>}{followUp.bring && <p><strong>Please bring:</strong> {followUp.bring}</p>}</div>;
}
export function DoctorSignature({ name }: { name: string }) {
  return <div className="sheet-sign"><div><p className="sheet-line">Doctor’s signature</p><p><strong>{name}</strong></p><Blank label="Reg. No." /></div></div>;
}

export default function PrescriptionPrint({ prescription }: { prescription: PrintablePrescription }) {
  const { patient, doctor, followUp } = prescription;
  return <PrintSheet className="prescription-print" label="Finalized prescription print view" clinic={prescription.clinic}
    title="Prescription" person={patient.fullName} reference={<>Date: <strong>{printDate(prescription.appointmentDate)}</strong></>}
    notice="DEMO COPY. NOT FOR CLINICAL USE." footer={<>Finalized in ClinicPluz on {printTime(prescription.finalizedAt)}. No automated clinical checks are made.</>}>
    <div className="sheet-meta">
      <p><strong>Patient</strong><span>{patient.fullName}</span></p>
      <p><strong>Age / Sex</strong><span>{patient.ageYears} years / {patient.sex}</span></p>
      <Blank label="Address" wide />
    </div>
    <PrescribedMedicines medications={prescription.medications} />
    {followUp && <NextVisit followUp={followUp} />}
    <DoctorSignature name={doctor.displayName} />
  </PrintSheet>;
}
