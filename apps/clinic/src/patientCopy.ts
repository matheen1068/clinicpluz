import type { EpisodeDetail } from './billingApi.ts';
import { ConsultationApiError, readEncounter, type Encounter, type PrintablePrescription } from './consultationApi.ts';
import { readFinalizedPrescription } from './prescriptionApi.ts';

/** Loads the clinical half of the patient copy. Throws rather than ever leaving out a prescription that exists. */
export async function loadPatientCopy(slug: string, detail: EpisodeDetail, csrfToken: string):
  Promise<{ receiptId: string; encounter: Encounter; prescription: PrintablePrescription | null }> {
  const { receipt, episode } = detail;
  if (!receipt) throw new ConsultationApiError(null, 'Receipt not issued');
  const encounter = await readEncounter(slug, receipt.appointmentId, receipt.clinicDate, csrfToken);
  if (encounter.status !== 'finalized' || !encounter.finalizedAt || encounter.patient.id !== receipt.patient.id) {
    throw new ConsultationApiError(null, 'Visit does not match the receipt');
  }
  if (episode.pharmacyDisposition === 'not_required') return { receiptId: receipt.id, encounter, prescription: null };
  const prescription = await readFinalizedPrescription(slug, {
    appointmentId: receipt.appointmentId, clinicDate: receipt.clinicDate,
    patientId: encounter.patient.id, patientName: encounter.patient.fullName,
    doctorId: encounter.doctor.id, doctorName: encounter.doctor.displayName,
    startAt: encounter.finalizedAt, finalizedAt: encounter.finalizedAt,
  }, csrfToken);
  return { receiptId: receipt.id, encounter, prescription };
}
