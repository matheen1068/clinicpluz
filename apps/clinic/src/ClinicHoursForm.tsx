import { useEffect, useState, type FormEvent } from 'react';
import { ClinicHoursError, clockLabel, getClinicHours, hoursLabel, hoursProblem, saveClinicHours, WEEKDAYS, type ClinicHours, type ClinicSession } from './clinicHours';

const START: ClinicHours = { sessions: [{ openMinute: 570, closeMinute: 1110 }], closedWeekdays: [], revision: 0 };
const TIMES = Array.from({ length: 49 }, (_, index) => index * 30);
const same = (a: ClinicHours, b: ClinicHours) => JSON.stringify([a.sessions, a.closedWeekdays]) === JSON.stringify([b.sessions, b.closedWeekdays]);

interface Props { clinicSlug: string; csrfToken: string; onSessionLost: () => void; onDirtyChange: (dirty: boolean) => void; onPendingChange: (pending: boolean) => void }

export default function ClinicHoursForm({ clinicSlug, csrfToken, onSessionLost, onDirtyChange, onPendingChange }: Props) {
  const [saved, setSaved] = useState<ClinicHours | null>(null);
  const [draft, setDraft] = useState<ClinicHours>(START);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [reload, setReload] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const changed = state === 'ready' && (saved ? !same(saved, draft) : !same(START, draft));
  const problem = hoursProblem(draft.sessions);

  useEffect(() => { onDirtyChange(changed); }, [changed, onDirtyChange]);
  useEffect(() => { onPendingChange(pending); }, [pending, onPendingChange]);
  useEffect(() => {
    const controller = new AbortController();
    setState('loading');
    void getClinicHours(clinicSlug, controller.signal).then((hours) => { if (!controller.signal.aborted) { setSaved(hours); setDraft(hours ?? START); setError(''); setState('ready'); } })
      .catch((caught: unknown) => { if (controller.signal.aborted) return; if (caught instanceof ClinicHoursError && caught.status === 401) onSessionLost(); else setState('failed'); });
    return () => controller.abort();
  }, [clinicSlug, reload]);

  function change(next: Partial<ClinicHours>) { setDraft((current) => ({ ...current, ...next })); setSuccess(''); setError(''); }
  function setSession(index: number, patch: Partial<ClinicSession>) { change({ sessions: draft.sessions.map((row, at) => at === index ? { ...row, ...patch } : row) }); }
  function split(on: boolean) {
    if (!on) { change({ sessions: [{ openMinute: draft.sessions[0].openMinute, closeMinute: draft.sessions[draft.sessions.length - 1].closeMinute }] }); return; }
    change({ sessions: [{ openMinute: 600, closeMinute: 780 }, { openMinute: 1020, closeMinute: 1260 }] });
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (pending || problem) return;
    setPending(true); setError(''); setSuccess('');
    try {
      const next = await saveClinicHours(clinicSlug, draft, csrfToken);
      setSaved(next); setDraft(next); setSuccess('Clinic hours saved. Reception can book these times now.');
    } catch (caught) {
      const status = caught instanceof ClinicHoursError ? caught.status : null;
      if (status === 401) onSessionLost();
      else setError(status === 409 ? 'Someone else changed the hours. Reload them, then make your change again.' : status === 403 ? 'Only a clinic admin can change the hours.' : 'Could not confirm the save. Reload the hours to check before trying again.');
    } finally { setPending(false); }
  }
  const picker = (label: string, value: number, onChange: (value: number) => void, times: number[]) => <label>{label}<select value={value} disabled={pending} onChange={(event) => onChange(Number(event.target.value))}>{times.map((time) => <option key={time} value={time}>{clockLabel(time)}</option>)}</select></label>;

  return <form className="workflow-card workflow-form clinic-hours" onSubmit={(event) => void save(event)} aria-label="Clinic hours"><h4>Clinic hours</h4>
    {state === 'loading' ? <p className="workflow-muted" role="status">Loading hours…</p> : state === 'failed' ? <p className="workflow-error" role="alert">The hours could not be loaded. <button type="button" className="workflow-link" onClick={() => setReload((value) => value + 1)}>Try again</button></p> : <>
      <p className={saved ? 'workflow-hint' : 'workflow-error'}>{saved ? `Now: ${hoursLabel(saved)}.` : 'Not set yet. Reception cannot book visits until you save the hours.'}</p>
      <label className="hours-check"><input type="checkbox" checked={draft.sessions.length === 2} disabled={pending} onChange={(event) => split(event.target.checked)} /> Two sessions a day, with a break between them</label>
      {draft.sessions.map((row, index) => <div className="workflow-fields" key={index}>
        {picker(draft.sessions.length === 2 ? (index ? 'Evening opens' : 'Morning opens') : 'Opens', row.openMinute, (openMinute) => setSession(index, { openMinute }), TIMES.slice(0, -1))}
        {picker(draft.sessions.length === 2 ? (index ? 'Evening closes' : 'Morning closes') : 'Closes', row.closeMinute, (closeMinute) => setSession(index, { closeMinute }), TIMES.slice(1))}</div>)}
      <fieldset className="hours-days"><legend>Closed every week on</legend>{WEEKDAYS.map((day, index) => <label key={day}><input type="checkbox" checked={draft.closedWeekdays.includes(index)} disabled={pending || (!draft.closedWeekdays.includes(index) && draft.closedWeekdays.length === 6)}
        onChange={(event) => change({ closedWeekdays: (event.target.checked ? [...draft.closedWeekdays, index] : draft.closedWeekdays.filter((item) => item !== index)).sort() })} /> {day}</label>)}</fieldset>
      <p className="workflow-hint">Visits are booked in 30-minute slots. Changing the hours does not cancel visits already booked.</p>
      {(problem || error) && <p className="workflow-error" role="alert">{problem || error}{error && <> <button type="button" className="workflow-link" onClick={() => setReload((value) => value + 1)}>Reload hours</button></>}</p>}
      {success && <p className="workflow-success" role="status">{success}</p>}
      <button type="submit" className="workflow-action" disabled={pending || !!problem || (!!saved && !changed)}>{pending ? 'Saving…' : 'Save hours'}</button></>}
  </form>;
}
