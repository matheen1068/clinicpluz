import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { ClinicRole } from './api';
import {
  ConsultationApiError, finalizeEncounter, getConsultationQueue, readEncounter, saveDraft, saveVitals,
  type ConsultationNote, type ConsultationQueueItem, type Encounter, type Medication,
} from './consultationApi';
import FollowUpPlan, { formatDay } from './FollowUpPlan';
import { completeForFinalize, finalizeProblems, emptyFollowUp, emptyMedication, emptyNote, followUpFormFrom, followUpPayload, followUpProblem, mergeRecoveredFields, parseVitalForm, snapshotEdits, VITAL_FIELDS, vitalFormFrom, type FollowUpForm, type RecoverySnapshot, type VitalForm } from './consultationForm';
import { pilotDateToday } from './workflowApi';
import { AllergyEditor } from './AllergyEditor';
import { MedicineEntry } from './MedicineEntry';
import PatientHistory from './PatientHistory';
import DoctorSchedule from './DoctorSchedule';
import { getClinicHours, type ClinicHours } from './clinicHours';
import ConsultationFee from './ConsultationFee';
import PrescriptionPrint from './PrescriptionPrint';
import { printDocument } from './PrintSheet';
import { medicationTimingText } from './medicationDirections';

interface Props {
  clinicSlug: string;
  csrfToken: string;
  role: ClinicRole;
  onSessionLost: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onPendingChange?: (pending: boolean) => void;
}

type DoctorSection = 'schedule' | 'overview' | 'vitals' | 'notes' | 'medicines' | 'review';
const DOCTOR_SECTIONS: { id: DoctorSection; label: string }[] = [
  { id: 'schedule', label: 'Schedule' }, { id: 'overview', label: 'Visit overview' },
  { id: 'vitals', label: 'Vitals' }, { id: 'notes', label: 'Consultation' },
  { id: 'medicines', label: 'Prescription' }, { id: 'review', label: 'Review & finish' },
];

const NOTE_FIELDS = [
  { key: 'chiefComplaint', label: 'Chief complaint' },
  { key: 'history', label: 'History' },
  { key: 'exam', label: 'Examination' },
  { key: 'assessment', label: 'Assessment' },
  { key: 'plan', label: 'Plan' },
] as const;
const MEDICATION_FIELDS = [
  { key: 'name', label: 'Medicine name' },
  { key: 'strength', label: 'Strength' },
  { key: 'dose', label: 'Dose' },
  { key: 'route', label: 'Route' },
  { key: 'duration', label: 'Duration' },
  { key: 'instructions', label: 'Instructions' },
] as const;

function RecoveryCopy({ snapshot, doctorRole, canRestore, onRestore, onDiscard }: {
  snapshot: RecoverySnapshot;
  doctorRole: boolean;
  canRestore: boolean;
  onRestore: () => void;
  onDiscard: () => void;
}) {
  return <section className="workflow-card consultation-recovery" aria-labelledby="recovery-heading">
    <h4 id="recovery-heading">Local edits kept for review</h4>
    <p>{canRestore ? 'The server record has been reloaded. Compare it with the local changes below before deciding what to keep.' : 'These unsaved changes remain available here while the server record cannot be edited.'} This copy exists only in this open browser tab.</p>
    <details><summary>Show local edits</summary><div className="consultation-recovery-content">
      {Object.keys(snapshot.vitalChanges).length > 0 && <div><strong>Changed observed time and vitals</strong>{snapshot.localObservedAt && <p>Local observation time: {snapshot.localObservedAt}</p>}<ul>{snapshot.vitalChanges.observedAt !== undefined && <li>Observed at: {snapshot.vitalChanges.observedAt || '—'}</li>}{VITAL_FIELDS.filter(({ key }) => snapshot.vitalChanges[key] !== undefined).map(({ key, label, unit }) => <li key={key}>{label}: {snapshot.vitalChanges[key] || '—'} {unit}</li>)}</ul></div>}
      {doctorRole && <>{Object.keys(snapshot.noteChanges).length > 0 && <div><strong>Changed doctor note fields</strong>{NOTE_FIELDS.filter(({ key }) => snapshot.noteChanges[key] !== undefined).map(({ key, label }) => <p key={key}><strong>{label}:</strong> {snapshot.noteChanges[key] || '—'}</p>)}</div>}{snapshot.medications !== null && <div><strong>Changed doctor-entered medicine list</strong>{snapshot.medications.length === 0 ? <p>None</p> : snapshot.medications.map((medicine, index) => <p key={index}>{index + 1}. {MEDICATION_FIELDS.map(({ key, label }) => `${label}: ${medicine[key] || '—'}`).join(' · ')} · {medicationTimingText(medicine)}</p>)}</div>}</>}
    </div></details>
    <div className="consultation-recovery-actions">{canRestore && <button type="button" className="workflow-action" onClick={onRestore}>Restore local edits to form</button>}<button type="button" className="workflow-link" onClick={onDiscard}>Discard local copy</button></div>
    {!canRestore && <p className="workflow-hint">Restore is available only after the server confirms this encounter is still an editable draft.</p>}
  </section>;
}

function clinicTime(value: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short',
  }).format(new Date(value));
}

function ConsultationDesk({ clinicSlug, csrfToken, role, onSessionLost, onDirtyChange, onPendingChange }: Props) {
  const doctorRole = role === 'doctor';
  const [doctorSection, setDoctorSection] = useState<DoctorSection>('schedule');
  const [date, setDate] = useState(pilotDateToday);
  const [queue, setQueue] = useState<ConsultationQueueItem[]>([]);
  const [queueLoading, setQueueLoading] = useState(true);
  const [queueError, setQueueError] = useState('');
  const [queueReload, setQueueReload] = useState(0);
  const [hours, setHours] = useState<ClinicHours | null>(null);
  useEffect(() => {
    if (!doctorRole) return;
    const controller = new AbortController();
    void getClinicHours(clinicSlug, controller.signal).then((value) => { if (!controller.signal.aborted) setHours(value); }).catch(() => undefined);
    return () => controller.abort();
  }, [clinicSlug, doctorRole, queueReload]);
  const [selected, setSelected] = useState<ConsultationQueueItem | null>(null);
  const [encounter, setEncounter] = useState<Encounter | null>(null);
  const [readLoading, setReadLoading] = useState(false);
  const [readError, setReadError] = useState('');
  const [visitError, setVisitError] = useState('');
  const [readReload, setReadReload] = useState(0);
  const [accessDenied, setAccessDenied] = useState(false);
  const [vitalForm, setVitalForm] = useState<VitalForm>(() => vitalFormFrom(null));
  const [vitalBaseline, setVitalBaseline] = useState<VitalForm>(() => vitalFormFrom(null));
  const [note, setNote] = useState<ConsultationNote>(emptyNote);
  const [noteBaseline, setNoteBaseline] = useState<ConsultationNote>(emptyNote);
  const [medications, setMedications] = useState<Medication[]>([]);
  const [medicationBaseline, setMedicationBaseline] = useState<Medication[]>([]);
  const [followUp, setFollowUp] = useState<FollowUpForm>(emptyFollowUp);
  const [followUpBaseline, setFollowUpBaseline] = useState<FollowUpForm>(emptyFollowUp);
  const [pending, setPending] = useState<'vitals' | 'draft' | 'finalize' | null>(null);
  const [feePending, setFeePending] = useState(false);
  const [actionError, setActionError] = useState('');
  const [actionSuccess, setActionSuccess] = useState('');
  const [needsReload, setNeedsReload] = useState(false);
  const [confirmFinal, setConfirmFinal] = useState(false);
  const [recoverySnapshot, setRecoverySnapshot] = useState<RecoverySnapshot | null>(null);
  const confirmButtonRef = useRef<HTMLButtonElement>(null);
  const readErrorRef = useRef<HTMLHeadingElement>(null);

  const vitalDirty = !!encounter && JSON.stringify(vitalForm) !== JSON.stringify(vitalBaseline);
  const noteDirty = !!encounter && doctorRole && (JSON.stringify(note) !== JSON.stringify(noteBaseline) ||
    JSON.stringify(medications) !== JSON.stringify(medicationBaseline) || JSON.stringify(followUp) !== JSON.stringify(followUpBaseline));
  const dirty = vitalDirty || noteDirty;
  const navigationRisk = dirty || needsReload || recoverySnapshot !== null;
  const navigationRiskRef = useRef(navigationRisk);
  navigationRiskRef.current = navigationRisk;

  useEffect(() => { onDirtyChange?.(navigationRisk); }, [navigationRisk, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  useEffect(() => { onPendingChange?.(pending !== null || feePending); }, [pending, feePending, onPendingChange]);
  useEffect(() => () => onPendingChange?.(false), [onPendingChange]);
  useEffect(() => { if (confirmFinal) confirmButtonRef.current?.focus(); }, [confirmFinal]);
  useEffect(() => { if (readError) readErrorRef.current?.focus(); }, [readError]);
  useEffect(() => {
    if (!navigationRisk && !pending && !feePending) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [navigationRisk, pending, feePending]);

  function handleAccessError(error: unknown, scope: 'module' | 'visit'): boolean {
    if (!(error instanceof ConsultationApiError)) return false;
    if (error.status === 401) { onSessionLost(); return true; }
    if (error.status === 403) {
      if (scope === 'module') {
        setAccessDenied(true); setQueue([]);
      } else {
        setVisitError('Access to that visit changed. Select another available visit.');
        setQueueReload((value) => value + 1);
      }
      setSelected(null); setEncounter(null); setRecoverySnapshot(null);
      const blankVitals = vitalFormFrom(null);
      const blankNote = emptyNote();
      setVitalForm(blankVitals); setVitalBaseline(blankVitals);
      setNote(blankNote); setNoteBaseline(blankNote);
      setMedications([]); setMedicationBaseline([]); setFollowUp(emptyFollowUp()); setFollowUpBaseline(emptyFollowUp());
      setNeedsReload(false); setActionError(''); setActionSuccess(''); setConfirmFinal(false);
      return true;
    }
    return false;
  }
  function safeToDiscard(): boolean {
    if (needsReload) return window.confirm('The last save or finalization is unverified. Leave this encounter before checking the server result?');
    if (recoverySnapshot) return window.confirm('Discard the local recovery copy and leave this encounter?');
    return !dirty || window.confirm('Discard unsaved consultation changes?');
  }
  function choose(item: ConsultationQueueItem) {
    if (selected?.appointmentId === item.appointmentId && selected.clinicDate === item.clinicDate) return;
    if (pending || feePending || !safeToDiscard()) return;
    setActionError(''); setActionSuccess(''); setNeedsReload(false); setConfirmFinal(false); setRecoverySnapshot(null); setVisitError('');
    setSelected(item); setEncounter(null);
    if (doctorRole) setDoctorSection('overview');
  }
  function chooseDate(next: string) {
    if (next === date) return;
    if (pending || feePending || !safeToDiscard()) return;
    setSelected(null); setEncounter(null); setActionError(''); setActionSuccess('');
    setNeedsReload(false); setConfirmFinal(false); setRecoverySnapshot(null); setVisitError(''); setDate(next);
    if (doctorRole) setDoctorSection('schedule');
  }
  function chooseDoctorSection(next: DoctorSection) {
    if (pending || feePending || (next !== 'schedule' && !selected)) return;
    setConfirmFinal(false);
    setDoctorSection(next);
  }
  function resetForms(value: Encounter) {
    const vitals = vitalFormFrom(value.vitals);
    setVitalForm(vitals); setVitalBaseline(vitals);
    const nextNote = value.note ?? emptyNote();
    setNote(nextNote); setNoteBaseline(nextNote);
    const nextMedications = value.medications ?? [];
    setMedications(nextMedications); setMedicationBaseline(nextMedications);
    const nextFollowUp = followUpFormFrom(value.followUp);
    setFollowUp(nextFollowUp); setFollowUpBaseline(nextFollowUp);
  }
  function matchesSelection(value: Encounter, item: ConsultationQueueItem): boolean {
    return value.appointmentId === item.appointmentId && value.clinicDate === item.clinicDate &&
      value.patient.id === item.patientId && value.doctor.id === item.doctorId &&
      value.clinic.slug === clinicSlug && (!doctorRole || (value.note !== undefined && value.medications !== undefined));
  }

  useEffect(() => {
    const controller = new AbortController();
    setQueue([]); setQueueLoading(true); setQueueError('');
    void getConsultationQueue(clinicSlug, date, controller.signal).then((items) => {
      if (!controller.signal.aborted) {
        setQueue(items);
        setSelected((current) => current
          ? items.find((item) => item.appointmentId === current.appointmentId && item.clinicDate === current.clinicDate) ?? current
          : null);
      }
    }).catch((error: unknown) => {
      if (!controller.signal.aborted && !handleAccessError(error, 'module')) setQueueError('Consultation queue unavailable. Retry before selecting a visit.');
    }).finally(() => { if (!controller.signal.aborted) setQueueLoading(false); });
    return () => controller.abort();
  }, [clinicSlug, date, queueReload]);

  useEffect(() => {
    if (!selected) return;
    const item = selected;
    const controller = new AbortController();
    setEncounter(null); setReadLoading(true); setReadError(''); setActionError(''); setConfirmFinal(false);
    void readEncounter(clinicSlug, item.appointmentId, item.clinicDate, csrfToken, controller.signal).then((value) => {
      if (controller.signal.aborted) return;
      if (!matchesSelection(value, item)) {
        setReadError('Visit identity could not be verified. Select the visit again.');
        return;
      }
      setEncounter(value); resetForms(value); setNeedsReload(false);
    }).catch((error: unknown) => {
      if (!controller.signal.aborted && !handleAccessError(error, 'visit')) setReadError('Could not load this encounter. Retry before editing.');
    }).finally(() => { if (!controller.signal.aborted) setReadLoading(false); });
    return () => controller.abort();
  }, [clinicSlug, csrfToken, selected?.appointmentId, selected?.clinicDate, readReload]);

  useEffect(() => {
    if (!selected || !encounter || navigationRisk || pending || feePending || readLoading) return;
    const item = selected;
    const currentEncounter = encounter;
    const controller = new AbortController();
    let fetching = false;
    async function refreshVisit() {
      if (fetching || controller.signal.aborted || document.visibilityState !== 'visible') return;
      fetching = true;
      try {
        const latest = await readEncounter(clinicSlug, item.appointmentId, item.clinicDate, csrfToken, controller.signal);
        if (controller.signal.aborted || navigationRiskRef.current || !matchesSelection(latest, item)) return;
        if (latest.revision !== currentEncounter.revision) {
          setEncounter(latest);
          resetForms(latest);
          setActionSuccess('This visit was updated by another staff member. The latest measurements are shown.');
        } else if (JSON.stringify(latest.patient.allergies ?? null) !== JSON.stringify(currentEncounter.patient.allergies ?? null)) {
          setEncounter((current) => current ? { ...current, patient: latest.patient } : current);
          setActionSuccess('This patient’s allergies were updated by another staff member.');
        }
      } catch (error) {
        if (!controller.signal.aborted) handleAccessError(error, 'visit');
      } finally { fetching = false; }
    }
    const timer = window.setInterval(() => { void refreshVisit(); }, 20_000);
    const onFocus = () => { void refreshVisit(); };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [clinicSlug, csrfToken, selected?.appointmentId, selected?.clinicDate, encounter?.revision, encounter?.patient.allergies,
    navigationRisk, pending, feePending, readLoading]);

  function writeError(error: unknown, kind: 'vitals' | 'draft' | 'finalize') {
    if (handleAccessError(error, 'visit')) return;
    if (error instanceof ConsultationApiError && error.status === 400) {
      setActionError(error.message === 'Draft is too long'
        ? 'The draft is too long to save. Shorten notes or medicine instructions and try again.'
        : 'The server rejected these details. Review the fields and try again.');
      return;
    }
    setNeedsReload(true);
    setConfirmFinal(false);
    setActionError(error instanceof ConsultationApiError && error.status === 409
      ? 'This encounter changed or was finalized elsewhere. Your edits remain on screen. Reload the server record before another save.'
      : `Could not confirm whether ${kind === 'finalize' ? 'finalization' : 'the save'} succeeded. Reload the server record before trying again.`);
  }
  function reloadEncounter() {
    if (pending || !selected) return;
    if (dirty) setRecoverySnapshot(snapshotEdits(vitalForm, vitalBaseline, note, noteBaseline, medications, medicationBaseline));
    setActionError(''); setActionSuccess(''); setReadReload((value) => value + 1);
  }

  function restoreLocalEdits() {
    if (!recoverySnapshot || !encounter || encounter.status === 'finalized') return;
    if ((Object.keys(recoverySnapshot.vitalChanges).length > 0 || recoverySnapshot.medications !== null) &&
        !window.confirm('Restore your changed fields over the reloaded values? Check all measurements and their observation time, and compare the medicine list before saving.')) return;
    const restored = mergeRecoveredFields(recoverySnapshot, vitalForm, note);
    setVitalForm(restored.vitals);
    if (doctorRole) {
      setNote(restored.note);
      if (recoverySnapshot.medications !== null) setMedications(recoverySnapshot.medications);
    }
    setRecoverySnapshot(null);
    setActionSuccess('Local edits restored in this browser. Review the server record before saving again.');
  }

  async function handleVitals(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || !encounter || pending || encounter.status === 'finalized' || needsReload) return;
    const input = parseVitalForm(vitalForm);
    if (!input) { setActionError('Check the observation time and measurement ranges. Enter at least one value, with both blood pressure values together.'); return; }
    setPending('vitals'); setActionError(''); setActionSuccess(''); setConfirmFinal(false);
    try {
      const saved = await saveVitals(clinicSlug, selected.appointmentId, selected.clinicDate, encounter.revision, input, csrfToken);
      if (!matchesSelection(saved, selected)) throw new ConsultationApiError(null, 'Visit identity mismatch');
      setEncounter(saved);
      const next = vitalFormFrom(saved.vitals);
      setVitalForm(next); setVitalBaseline(next);
      setActionSuccess('Vitals saved to the encounter.');
      setQueueReload((value) => value + 1);
    } catch (error) { writeError(error, 'vitals'); }
    finally { setPending(null); }
  }

  function handleDraft(event: FormEvent<HTMLFormElement>) { event.preventDefault(); void saveDraftNow(); }
  /** Returns true only when the server confirmed the save. */
  async function saveDraftNow(): Promise<boolean> {
    if (!doctorRole || !selected || !encounter || pending || encounter.status === 'finalized' || needsReload) return false;
    if (medications.length > 20) { setActionError('Use at most 20 doctor-entered medication entries.'); return false; }
    if (medications.some((medication) => !medication.name.trim())) { setActionError('Enter a name for each medicine or remove its empty row.'); return false; }
    const followUpIssue = followUpProblem(followUp, selected.clinicDate);
    if (followUpIssue) { setActionError(followUpIssue); return false; }
    setPending('draft'); setActionError(''); setActionSuccess(''); setConfirmFinal(false);
    try {
      const saved = await saveDraft(clinicSlug, selected.appointmentId, selected.clinicDate, encounter.revision, note, medications, csrfToken, followUpPayload(followUp));
      if (!matchesSelection(saved, selected)) throw new ConsultationApiError(null, 'Visit identity mismatch');
      setEncounter(saved);
      const nextFollowUp = followUpFormFrom(saved.followUp);
      setFollowUp(nextFollowUp); setFollowUpBaseline(nextFollowUp);
      const nextNote = saved.note ?? emptyNote();
      const nextMedications = saved.medications ?? [];
      setNote(nextNote); setNoteBaseline(nextNote);
      setMedications(nextMedications); setMedicationBaseline(nextMedications);
      setActionSuccess('Consultation draft saved. It is not finalized.');
      setQueueReload((value) => value + 1);
      return true;
    } catch (error) { writeError(error, 'draft'); return false; }
    finally { setPending(null); }
  }
  const stepIndex = DOCTOR_SECTIONS.findIndex((item) => item.id === doctorSection);
  const previousStep = stepIndex > 0 ? DOCTOR_SECTIONS[stepIndex - 1] : null;
  const nextStep = stepIndex >= 0 && stepIndex < DOCTOR_SECTIONS.length - 1 ? DOCTOR_SECTIONS[stepIndex + 1] : null;
  const saveOnNext = (doctorSection === 'notes' || doctorSection === 'medicines') && noteDirty && encounter?.status === 'draft' && !needsReload;
  async function goToStep(target: DoctorSection, saveFirst: boolean) {
    if (pending || feePending) return;
    if (saveFirst && !(await saveDraftNow())) return;
    setConfirmFinal(false); setDoctorSection(target);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function handleFinalize() {
    if (!doctorRole || !selected || !encounter || !confirmFinal || pending || needsReload || dirty ||
        encounter.status !== 'draft' || encounter.revision < 1 || !completeForFinalize(note, medications)) return;
    setPending('finalize'); setActionError(''); setActionSuccess('');
    try {
      const finalized = await finalizeEncounter(clinicSlug, selected.appointmentId, selected.clinicDate, encounter.revision, csrfToken);
      if (!matchesSelection(finalized, selected) || finalized.status !== 'finalized') throw new ConsultationApiError(null, 'Finalization not confirmed');
      setEncounter(finalized); resetForms(finalized); setConfirmFinal(false);
      setActionSuccess('Encounter finalized by the server. It is now read-only.');
      setQueueReload((value) => value + 1);
    } catch (error) { writeError(error, 'finalize'); }
    finally { setPending(null); }
  }

  const printable = doctorRole && encounter?.status === 'finalized' ? encounter.printablePrescription : undefined;

  if (accessDenied) return <section className="workflow-access" role="alert"><h3>Consultation access unavailable</h3><p>This clinic, role, or doctor assignment does not allow consultation access. Contact your clinic administrator.</p></section>;

  return <div className="consultation">
    <div className="workflow-intro"><div><span className="eyebrow">CLINICAL WORKSPACE</span><h3>{doctorRole ? 'Doctor workspace' : 'Observed vitals'}</h3><p>{doctorRole ? 'Review your assigned visits, record care, and finalize your own draft.' : 'Record measured vitals for an existing clinic visit. The assigned doctor sees the same saved measurements.'}</p></div><span className="workflow-pilot">Synthetic pilot only</span></div>
    <p className="workflow-notice">Staff enter measured vitals; only the assigned doctor enters findings and medicines. This workspace does not make clinical decisions. Recorded allergies are shown and matched to medicine names by text only; that is not a medicine-safety check. Do not enter real patient data in staging.</p>
    {doctorRole && <nav className="consultation-tabs" aria-label="Doctor visit sections">
      {DOCTOR_SECTIONS.map(({ id, label }) => <button key={id} type="button"
        aria-current={doctorSection === id ? 'page' : undefined}
        disabled={!!pending || feePending || (id !== 'schedule' && !selected)}
        onClick={() => chooseDoctorSection(id)}>{label}{id === 'vitals' && vitalDirty ? ' •' : ''}{(id === 'notes' || id === 'medicines') && noteDirty ? ' •' : ''}</button>)}
    </nav>}
    <div className={`consultation-layout${doctorRole ? ' is-doctor' : ''}`}>
      {(!doctorRole || doctorSection === 'schedule') && <section className="workflow-card consultation-list" aria-labelledby="consultation-queue-heading">
        <div className="workflow-card-head"><div><span className="workflow-step">01</span><h4 id="consultation-queue-heading">{doctorRole ? 'My daily schedule' : 'Clinic visits'}</h4></div><p>Choose a recorded appointment to open its encounter.</p></div>
        <div className="consultation-queue-controls"><label>Clinic date<input type="date" value={date} onChange={(event) => chooseDate(event.target.value)} /></label><button type="button" className="workflow-link" disabled={queueLoading} onClick={() => setQueueReload((value) => value + 1)}>Refresh list</button></div>
        {visitError && <p className="workflow-error" role="alert">{visitError}</p>}
        {queueLoading ? <p className="workflow-muted" role="status">Loading visits…</p> : queueError ? <p className="workflow-error" role="alert">{queueError}</p> : doctorRole ? <DoctorSchedule date={date} hours={hours} visits={queue} selected={selected} onSelect={choose} /> : queue.length === 0 ? <p className="workflow-empty" role="status">No visits found for this date.</p> : <div className="consultation-visit-list">{queue.map((item) => <button type="button" key={item.appointmentId} className={`consultation-visit${selected?.appointmentId === item.appointmentId ? ' is-selected' : ''}`} onClick={() => choose(item)} aria-pressed={selected?.appointmentId === item.appointmentId}><span className="consultation-visit-top"><strong>{item.patientName}</strong><span>{item.encounterStatus === 'finalized' ? 'Finalized' : 'Not started / draft'}</span></span><span>{item.doctorName}</span><span>{clinicTime(item.startAt)} · {item.appointmentStatus.replaceAll('_', ' ')}</span></button>)}</div>}
      </section>}

      {(!doctorRole || doctorSection !== 'schedule') && <div className="consultation-main">
        {!selected ? <section className="workflow-card consultation-empty" role="status"><span className="workflow-step">02</span><h4>Select a visit</h4><p>Choose an existing appointment from the list to view or record its encounter.</p></section> : readLoading ? <section className="workflow-card consultation-empty" role="status"><h4>Loading encounter…</h4><p>Checking visit and staff access.</p></section> : readError || !encounter ? <><section className="workflow-card consultation-empty" role="alert"><h4 ref={readErrorRef} tabIndex={-1}>Encounter unavailable</h4><p>{readError || 'The encounter could not be verified.'}</p><button type="button" className="workflow-link" onClick={reloadEncounter}>Retry encounter</button></section>{recoverySnapshot && <RecoveryCopy snapshot={recoverySnapshot} doctorRole={doctorRole} canRestore={false} onRestore={restoreLocalEdits} onDiscard={() => setRecoverySnapshot(null)} />}</> : <>
          <section className="workflow-card consultation-identity" aria-labelledby="encounter-heading">
            <div className="consultation-identity-top"><div><span className="eyebrow">VISIT RECORD</span><h4 id="encounter-heading">{encounter.patient.fullName}</h4><p>{encounter.patient.ageYears} years at registration · {encounter.patient.sex} · {encounter.doctor.displayName}</p></div><span className={`consultation-status${encounter.status === 'finalized' ? ' is-final' : ''}`}>{encounter.status === 'finalized' ? 'Finalized' : encounter.revision === 0 ? 'Not started' : 'Draft'}</span></div>
            <AllergyEditor key={encounter.appointmentId} clinicSlug={clinicSlug} csrfToken={csrfToken} appointmentId={selected.appointmentId} clinicDate={selected.clinicDate}
              allergies={encounter.patient.allergies ?? null} disabled={!!pending || feePending} onSessionLost={onSessionLost}
              onSaved={(saved) => setEncounter((current) => current && current.appointmentId === saved.appointmentId
                ? { ...current, patient: saved.patient } : current)} />
            <p className="consultation-meta">Appointment: {clinicTime(selected.startAt)} · Clinic date: {selected.clinicDate} · {encounter.clinic.displayName}</p>
            {encounter.status === 'finalized' && encounter.finalizedAt && <p className="consultation-meta">Finalized: {clinicTime(encounter.finalizedAt)}</p>}
            <button type="button" className="workflow-link consultation-refresh" onClick={reloadEncounter} disabled={!!pending || feePending}>Refresh visit</button>
          </section>

          {doctorRole && doctorSection === 'overview' && <ConsultationFee key={`${clinicSlug}:${selected.appointmentId}:${selected.clinicDate}`}
            clinicSlug={clinicSlug} appointmentId={selected.appointmentId} clinicDate={selected.clinicDate}
            patientName={encounter.patient.fullName} appointmentStatus={selected.appointmentStatus}
            encounterStatus={encounter.status} csrfToken={csrfToken}
            onSessionLost={onSessionLost} onBusyChange={setFeePending} />}

          {doctorRole && doctorSection === 'overview' && <PatientHistory key={`${clinicSlug}:${selected.appointmentId}:${selected.clinicDate}:${encounter.patient.id}`}
            clinicSlug={clinicSlug} appointmentId={selected.appointmentId} clinicDate={selected.clinicDate}
            patientId={encounter.patient.id} currentVisitAt={selected.startAt} csrfToken={csrfToken}
            onSessionLost={onSessionLost} />}

          {doctorRole && doctorSection === 'overview' && <section className="workflow-card consultation-section" aria-labelledby="overview-vitals-heading">
            <div className="workflow-card-head"><div><span className="workflow-step">02</span><h4 id="overview-vitals-heading">Latest observed vitals</h4></div><p>Measurements saved by reception, nursing, or the doctor appear in this visit record.</p></div>
            {encounter.vitals ? <><p className="consultation-recorded">Recorded by {encounter.vitals.recordedByDisplayName} at {clinicTime(encounter.vitals.recordedAt)} · observed {clinicTime(encounter.vitals.observedAt)}</p><div className="consultation-vital-grid">{VITAL_FIELDS.filter(({ key }) => encounter.vitals?.[key] !== undefined).map(({ key, label, unit }) => <div className="consultation-vital-read" key={key}><span>{label}</span><strong>{encounter.vitals?.[key]} {unit}</strong></div>)}</div></> : <p className="workflow-empty">No vitals recorded for this visit yet.</p>}
            <button type="button" className="workflow-link consultation-refresh" onClick={() => chooseDoctorSection('vitals')}>Open vitals</button>
          </section>}

          {actionError && <div className="workflow-error consultation-feedback" role="alert"><p>{actionError}</p>{needsReload && <button type="button" className="workflow-link" onClick={reloadEncounter}>Reload server record</button>}</div>}
          {actionSuccess && <p className="workflow-success consultation-feedback" role="status">{actionSuccess}</p>}
          {recoverySnapshot && <RecoveryCopy snapshot={recoverySnapshot} doctorRole={doctorRole} canRestore={encounter.status === 'draft'} onRestore={restoreLocalEdits} onDiscard={() => setRecoverySnapshot(null)} />}

          {(!doctorRole || doctorSection === 'vitals') && <section className="workflow-card consultation-section" aria-labelledby="vitals-heading"><div className="workflow-card-head"><div><span className="workflow-step">02</span><h4 id="vitals-heading">Observed vitals</h4></div><p>Enter measured values with units and the time they were observed.</p></div>
            {encounter.vitals && <p className="consultation-recorded">Last recorded by {encounter.vitals.recordedByDisplayName} at {clinicTime(encounter.vitals.recordedAt)} · observed {clinicTime(encounter.vitals.observedAt)}</p>}
            {encounter.status === 'finalized' ? <div className="consultation-vital-grid">{encounter.vitals ? VITAL_FIELDS.filter(({ key }) => encounter.vitals?.[key] !== undefined).map(({ key, label, unit }) => <div className="consultation-vital-read" key={key}><span>{label}</span><strong>{encounter.vitals?.[key]} {unit}</strong></div>) : <p className="workflow-empty">No vitals recorded.</p>}</div> : <form onSubmit={handleVitals} aria-busy={pending === 'vitals'}><div className="consultation-vital-grid"><label className="consultation-observed">Observed at · Asia/Kolkata<input type="datetime-local" value={vitalForm.observedAt} onChange={(event) => setVitalForm({ ...vitalForm, observedAt: event.target.value })} required disabled={!!pending || needsReload} /></label>{VITAL_FIELDS.map(({ key, label, unit }) => <label key={key}>{label} <span className="workflow-optional">{unit}</span><input type="number" min={key === 'spo2Percent' || key === 'temperatureC' || key === 'weightKg' || key === 'heightCm' ? '0' : '1'} max={key === 'systolicBpMmHg' ? '400' : key === 'diastolicBpMmHg' ? '300' : key === 'pulseBpm' ? '350' : key === 'spo2Percent' ? '100' : key === 'temperatureC' ? '50' : key === 'weightKg' ? '500' : '300'} step="any" inputMode="decimal" value={vitalForm[key]} onChange={(event) => setVitalForm({ ...vitalForm, [key]: event.target.value })} disabled={!!pending || needsReload} /></label>)}</div><button className="workflow-action consultation-save" type="submit" disabled={!!pending || needsReload || !vitalDirty}>Save measured vitals</button></form>}
          </section>}

          {doctorRole && doctorSection === 'notes' && encounter.note && encounter.medications && <section className="workflow-card consultation-section" aria-labelledby="note-heading">
            <div className="workflow-card-head"><div><span className="workflow-step">03</span><h4 id="note-heading">Doctor consultation</h4></div><p>Clinical findings are entered by the assigned doctor.</p></div>
            {encounter.status === 'finalized' ? <div className="consultation-readonly">{NOTE_FIELDS.map(({ key, label }) => <div key={key}><strong>{label}</strong><p>{encounter.note?.[key] || 'Not recorded'}</p></div>)}</div> : <form onSubmit={handleDraft} aria-busy={pending === 'draft'}>
              <div className="consultation-note-fields">{NOTE_FIELDS.map(({ key, label }) => <label key={key}>{label}{(key === 'assessment' || key === 'plan') && <span className="workflow-optional"> required before finalizing</span>}<textarea rows={key === 'history' || key === 'exam' ? 3 : 2} maxLength={3000} value={note[key]} onChange={(event) => setNote({ ...note, [key]: event.target.value })} disabled={!!pending || needsReload} /></label>)}</div>
              <button className="workflow-action consultation-save" type="submit" disabled={!!pending || needsReload || !noteDirty}>Save consultation draft</button>
            </form>}
          </section>}

          {doctorRole && doctorSection === 'medicines' && encounter.note && encounter.medications && <section className="workflow-card consultation-section" aria-labelledby="medicines-heading">
            <div className="workflow-card-head"><div><span className="workflow-step">04</span><h4 id="medicines-heading">Prescription</h4></div><p>Only the assigned doctor enters medicines. Save them with the consultation draft.</p></div>
            {encounter.status === 'finalized' ? <div className="consultation-readonly">{encounter.medications.length === 0 ? <p>No medicines recorded.</p> : encounter.medications.map((medicine, index) => <div className="consultation-med-read" key={index}><strong>{index + 1}. {medicine.name} {medicine.strength}</strong><p>{medicine.dose} · {medicine.route} · {medicationTimingText(medicine)} · {medicine.duration}</p><p>{medicine.instructions}</p></div>)}{encounter.followUp && <div className="consultation-med-read"><strong>Next visit: {formatDay(encounter.followUp.date)}</strong>{encounter.followUp.purpose && <p>Purpose: {encounter.followUp.purpose}</p>}{encounter.followUp.bring && <p>Bring: {encounter.followUp.bring}</p>}</div>}</div> : <form onSubmit={handleDraft} aria-busy={pending === 'draft'}>
              <div className="consultation-meds-head"><h5>Doctor-entered prescription items</h5><button type="button" className="workflow-link" disabled={!!pending || needsReload || medications.length >= 20} onClick={() => setMedications([...medications, emptyMedication()])}>Add medicine</button></div>
              {medications.length === 0 && <p className="workflow-empty">No medicine entries. A consultation may be finalized without a prescription.</p>}
              {medications.map((medicine, index) => <MedicineEntry key={index} clinicSlug={clinicSlug} csrfToken={csrfToken}
                index={index} medicine={medicine} allergies={encounter.patient.allergies} disabled={!!pending || needsReload} onSessionLost={onSessionLost}
                onChange={(value) => setMedications((current) => current.map((item, itemIndex) => itemIndex === index ? value : item))}
                onRemove={() => setMedications((current) => current.filter((_, itemIndex) => itemIndex !== index))} />)}
              <FollowUpPlan value={followUp} clinicDate={encounter.clinicDate} disabled={!!pending || needsReload} onChange={setFollowUp} />
              <button className="workflow-action consultation-save" type="submit" disabled={!!pending || needsReload || !noteDirty}>Save prescription draft</button>
            </form>}
          </section>}

          {doctorRole && doctorSection === 'review' && encounter.status === 'draft' && encounter.note && <section className="workflow-card consultation-section consultation-finalize" aria-labelledby="finalize-heading"><div className="workflow-card-head"><div><span className="workflow-step">05</span><h4 id="finalize-heading">Finalize encounter</h4></div><p>Review saved consultation and prescription entries before finishing. Finalization is read-only afterward.</p></div>
            {finalizeProblems(note, medications).length > 0 ? <div className="finish-blockers" role="status"><strong>Still needed before you can finish</strong>
              {(['notes', 'medicines'] as const).map((section) => {
                const items = finalizeProblems(note, medications).filter((item) => item.section === section);
                return items.length > 0 && <div key={section}><ul>{items.map((item) => <li key={item.text}>{item.text}</li>)}</ul>
                  <button type="button" className="workflow-action" disabled={!!pending || feePending} onClick={() => void goToStep(section, false)}>{section === 'notes' ? 'Go to consultation' : 'Go to prescription'}</button></div>;
              })}
            </div> : vitalDirty ? <div className="finish-blockers" role="status"><strong>The vitals have unsaved changes</strong><div><button type="button" className="workflow-action" onClick={() => void goToStep('vitals', false)}>Go to vitals</button></div></div>
            : noteDirty || encounter.revision === 0 ? <div className="finish-blockers" role="status"><strong>Your latest changes aren’t saved yet</strong><div><button type="button" className="workflow-action" disabled={!!pending || needsReload} onClick={() => void saveDraftNow()}>{pending === 'draft' ? 'Saving…' : 'Save now'}</button></div></div> : !confirmFinal ? <button type="button" className="workflow-link consultation-finalize-start" onClick={() => setConfirmFinal(true)} disabled={!!pending || needsReload}>Finish this visit</button> : <div className="consultation-confirm" role="group" aria-label="Confirm encounter finalization"><p>Finalize this saved draft for {encounter.patient.fullName}? You cannot edit it in this pilot. The server will confirm the final status.</p><div><button type="button" className="workflow-link" onClick={() => setConfirmFinal(false)}>Cancel</button><button ref={confirmButtonRef} type="button" className="workflow-action" onClick={handleFinalize} disabled={!!pending || needsReload}>{pending === 'finalize' ? 'Finalizing…' : 'Confirm finalization'}</button></div></div>}
          </section>}

          {doctorSection === 'review' && printable && <section className="workflow-card consultation-section consultation-print-action"><div><h4>Finalized prescription</h4><p>Print the server-confirmed prescription for this synthetic pilot.</p></div><button type="button" className="workflow-action" onClick={() => void printDocument(`Prescription ${printable.appointmentDate}`)}>Print prescription</button></section>}
          {doctorRole && doctorSection !== 'schedule' && <nav className="step-nav" aria-label="Move between visit steps">
            {previousStep ? <button type="button" className="workflow-link" disabled={!!pending || feePending} onClick={() => void goToStep(previousStep.id, false)}>← Back: {previousStep.label}</button> : <span />}
            {nextStep && <button type="button" className="workflow-action" disabled={!!pending || feePending} onClick={() => void goToStep(nextStep.id, saveOnNext)}>{pending === 'draft' ? 'Saving…' : `${saveOnNext ? 'Save & next' : 'Next'}: ${nextStep.label} →`}</button>}
          </nav>}
        </>}
      </div>}
    </div>

    {printable && <PrescriptionPrint prescription={printable} />}
  </div>;
}

export default function Consultation(props: Props) {
  if (!['nurse', 'doctor', 'receptionist', 'clinic_admin'].includes(props.role)) return <section className="workflow-access" role="status"><h3>No consultation access</h3><p>Only authorized vitals staff and assigned doctors can open this pilot module.</p></section>;
  return <ConsultationDesk {...props} />;
}
