import type { Receipt } from './billingApi';
import BillingReceiptPrint from './BillingReceiptPrint';
import type { Encounter, PrintablePrescription } from './consultationApi';
import { VITAL_FIELDS } from './consultationForm';
import { DoctorSignature, NextVisit, PrescribedMedicines } from './PrescriptionPrint';
import { Blank, PrintSheet, printDate, printTime, type Letterhead } from './PrintSheet';

export interface PatientCopy {
  receiptId: string;
  encounter: Encounter;
  /** null only when the clinic record says no medicines were prescribed. */
  prescription: PrintablePrescription | null;
}

/** What the patient takes home after paying: the visit and prescription first, then the bill on its own page. */
export default function PatientCopyPrint({ copy, receipt, letterhead }: { copy: PatientCopy; receipt: Receipt; letterhead: Letterhead | null }) {
  const { encounter, prescription } = copy;
  const { patient, vitals } = encounter;
  const measured = vitals ? VITAL_FIELDS.filter(({ key }) => vitals[key] !== undefined && key !== 'diastolicBpMmHg') : [];
  return <div className="patient-copy-print">
    <PrintSheet className="visit-summary-print" label="Visit summary and prescription" person={patient.fullName}
      clinic={prescription?.clinic ?? { ...letterhead, displayName: encounter.clinic.displayName }}
      title={prescription ? 'Visit summary and prescription' : 'Visit summary'} reference={<>Date: <strong>{printDate(encounter.clinicDate)}</strong></>}
      notice="DEMO COPY. NOT FOR CLINICAL USE." footer={<>Finalized in ClinicPluz on {printTime(encounter.finalizedAt!)}. No automated clinical checks are made.</>}>
      <div className="sheet-meta">
        <p><strong>Patient</strong><span>{patient.fullName}</span></p>
        <p><strong>Age / Sex</strong><span>{patient.ageYears} years / {patient.sex}</span></p>
        <p><strong>Doctor</strong><span>{encounter.doctor.displayName}</span></p>
        <p><strong>Allergies</strong><span>{!patient.allergies ? 'Not recorded' : patient.allergies.length ? patient.allergies.join(', ') : 'None known'}</span></p>
        <Blank label="Address" wide />
      </div>
      <div className="sheet-vitals"><h3>Vitals{vitals && <small> measured {printTime(vitals.observedAt)}</small>}</h3>
        {measured.length === 0 ? <p>Not recorded for this visit.</p> : <dl>{measured.map(({ key, label, unit }) => <div key={key}><dt>{key === 'systolicBpMmHg' ? 'Blood pressure' : label}</dt>
          <dd>{key === 'systolicBpMmHg' ? `${vitals!.systolicBpMmHg}/${vitals!.diastolicBpMmHg ?? '-'}` : vitals![key]} {unit}</dd></div>)}</dl>}
      </div>
      {prescription ? <PrescribedMedicines medications={prescription.medications} /> : <p className="sheet-none">No medicines were prescribed at this visit.</p>}
      {encounter.followUp && <NextVisit followUp={encounter.followUp} />}
      <DoctorSignature name={encounter.doctor.displayName} />
    </PrintSheet>
    <BillingReceiptPrint receipt={receipt} letterhead={letterhead} />
  </div>;
}
