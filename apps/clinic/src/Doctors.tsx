import { useEffect, useState, type FormEvent } from 'react';
import { addClinicDoctor, DETAIL_FIELDS, DETAIL_LIMITS, detailsProblem, DoctorsApiError, listClinicDoctors, saveDoctorDetails, type ClinicDoctor, type DoctorDetails } from './doctorsApi';
import { DoctorCredentials } from './PrintSheet';
import ClinicHoursForm from './ClinicHoursForm';

const LABELS: Record<keyof DoctorDetails, { label: string; hint: string }> = {
  qualifications: { label: 'Degrees', hint: 'e.g. MBBS, MD (General Medicine)' },
  specialization: { label: 'Speciality', hint: 'e.g. General Physician' },
  registrationNumber: { label: 'Registration number', hint: 'e.g. 123456' },
  registrationCouncil: { label: 'Medical council', hint: 'e.g. Tamil Nadu Medical Council' },
};
const pick = (doctor: ClinicDoctor): DoctorDetails => ({ qualifications: doctor.qualifications, specialization: doctor.specialization, registrationNumber: doctor.registrationNumber, registrationCouncil: doctor.registrationCouncil });

interface Props { clinicSlug: string; csrfToken: string; onSessionLost: () => void; onDirtyChange: (dirty: boolean) => void; onPendingChange: (pending: boolean) => void }

export default function Doctors({ clinicSlug, csrfToken, onSessionLost, onDirtyChange, onPendingChange }: Props) {
  const [doctors, setDoctors] = useState<ClinicDoctor[]>([]);
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const [drafts, setDrafts] = useState<Record<string, DoctorDetails>>({});
  const [username, setUsername] = useState('');
  const [pending, setPending] = useState(false);
  const [hoursDirty, setHoursDirty] = useState(false);
  const [hoursPending, setHoursPending] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const changed = (doctor: ClinicDoctor) => !!drafts[doctor.id] && DETAIL_FIELDS.some((field) => drafts[doctor.id][field].trim() !== doctor[field]);
  const dirty = doctors.some(changed);

  useEffect(() => { onDirtyChange(dirty || hoursDirty); }, [dirty, hoursDirty, onDirtyChange]);
  useEffect(() => { onPendingChange(pending || hoursPending); }, [pending, hoursPending, onPendingChange]);
  useEffect(() => () => { onDirtyChange(false); onPendingChange(false); }, [onDirtyChange, onPendingChange]);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    void listClinicDoctors(clinicSlug, controller.signal).then((items) => { if (!controller.signal.aborted) { setDoctors(items); setDrafts({}); setError(''); } })
      .catch((caught: unknown) => { if (!controller.signal.aborted) fail(caught, 'The doctor list could not be loaded. Try Refresh.'); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [clinicSlug, reload]);

  function fail(caught: unknown, fallback: string, conflict = fallback, missing = fallback) {
    const status = caught instanceof DoctorsApiError ? caught.status : null;
    if (status === 401) { onSessionLost(); return; }
    setError(status === 409 ? conflict : status === 404 ? missing : status === 403 ? 'Only a clinic admin can manage doctors.' : fallback);
  }
  async function run(work: () => Promise<void>) {
    if (pending) return;
    setPending(true); setError(''); setSuccess('');
    try { await work(); } finally { setPending(false); }
  }
  function save(event: FormEvent, doctor: ClinicDoctor) {
    event.preventDefault();
    const draft = drafts[doctor.id] ?? pick(doctor);
    const problem = detailsProblem(draft);
    if (problem) { setSuccess(''); setError(problem); return; }
    void run(async () => {
      try {
        const saved = await saveDoctorDetails(clinicSlug, doctor, draft, csrfToken);
        setDoctors((rows) => rows.map((row) => row.id === saved.id ? saved : row));
        setDrafts(({ [saved.id]: _done, ...rest }) => rest);
        setSuccess(`Saved. ${saved.displayName}’s details now appear on prescriptions.`);
      } catch (caught) { fail(caught, 'Could not confirm the save. Refresh to check before trying again.', 'These details were changed elsewhere. Refresh, then make your change again.'); }
    });
  }
  function add(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      try {
        const doctor = await addClinicDoctor(clinicSlug, username, csrfToken);
        setDoctors((rows) => [...rows, doctor]); setUsername('');
        setSuccess(`${doctor.displayName} added. Fill in their degrees and registration number below.`);
      } catch (caught) { fail(caught, 'Could not add this doctor. Check the username and try again.', 'This doctor is already on the list.', 'No active doctor sign-in has that username. Invite them from the control panel first, with the role Doctor.'); }
    });
  }

  return <section className="doctors workflow" aria-labelledby="doctors-title">
    <div className="workflow-intro"><div><span className="eyebrow">CLINIC ADMIN</span><h3 id="doctors-title">Doctors & hours</h3><p>Doctor details print on every prescription. Clinic hours decide which times reception can book.</p></div>
      <button type="button" className="workflow-link" disabled={pending || loading} onClick={() => { if (!dirty || window.confirm('Discard unsaved doctor details?')) { setSuccess(''); setReload((value) => value + 1); } }}>Refresh doctors</button></div>
    <ClinicHoursForm clinicSlug={clinicSlug} csrfToken={csrfToken} onSessionLost={onSessionLost} onDirtyChange={setHoursDirty} onPendingChange={setHoursPending} />
    {error && <p className="workflow-error" role="alert">{error}</p>}
    {success && <p className="workflow-success" role="status">{success}</p>}
    {loading ? <p className="workflow-muted" role="status">Loading doctors…</p> : doctors.length === 0 && !error ? <p className="workflow-empty">No doctors yet. Add the first one below.</p>
      : doctors.map((doctor) => {
        const draft = drafts[doctor.id] ?? pick(doctor);
        return <form key={doctor.id} className="workflow-card workflow-form doctor-card" onSubmit={(event) => save(event, doctor)} aria-label={doctor.displayName}>
          <div className="doctor-fields"><h4>{doctor.displayName}{!doctor.active && ' (inactive)'}</h4>
            {!doctor.linked && <p className="workflow-hint">Not linked to a sign-in, so this doctor cannot open visits.</p>}
            <div className="workflow-fields">{DETAIL_FIELDS.map((field) => <label key={field}>{LABELS[field].label}<input value={draft[field]} maxLength={DETAIL_LIMITS[field]} placeholder={LABELS[field].hint} disabled={pending} autoComplete="off"
              onChange={(event) => setDrafts((all) => ({ ...all, [doctor.id]: { ...draft, [field]: event.target.value } }))} /></label>)}</div>
            <button type="submit" className="workflow-action" disabled={pending || !changed(doctor)}>{pending ? 'Saving…' : 'Save details'}</button></div>
          <div className="doctor-preview"><span>How it prints</span><DoctorCredentials doctor={{ ...doctor, ...draft }} /></div>
        </form>;
      })}
    <form className="workflow-card workflow-form doctor-add" onSubmit={add}><h4>Add a doctor</h4><p className="workflow-hint">First invite them in the control panel with the role Doctor. Then enter the username they sign in with.</p>
      <div><label>Doctor’s username<input value={username} onChange={(event) => setUsername(event.target.value)} autoCapitalize="none" autoComplete="off" spellCheck={false} maxLength={128} disabled={pending} required /></label>
        <button type="submit" className="workflow-action" disabled={pending || username.trim().length < 3}>Add doctor</button></div></form>
  </section>;
}
