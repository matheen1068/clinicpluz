import { useState, type FormEvent } from 'react';
import { AllergyBanner } from './AllergyBanner';
import { parseAllergyInput } from './allergyCheck';
import { ConsultationApiError, saveAllergies, type Encounter } from './consultationApi';

interface Props {
  clinicSlug: string; csrfToken: string; appointmentId: string; clinicDate: string;
  allergies: string[] | null; disabled: boolean;
  onSaved: (encounter: Encounter) => void; onSessionLost: () => void;
}

/** Allergy line with an inline editor. Saving never touches the visit's vitals, notes or medicines. */
export function AllergyEditor({ clinicSlug, csrfToken, appointmentId, clinicDate, allergies, disabled, onSaved, onSessionLost }: Props) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function save(list: string[]) {
    if (busy) return;
    setBusy(true); setError('');
    try {
      onSaved(await saveAllergies(clinicSlug, appointmentId, clinicDate, allergies, list, csrfToken));
      setOpen(false);
    } catch (caught) {
      const status = caught instanceof ConsultationApiError ? caught.status : null;
      if (status === 401) { onSessionLost(); return; }
      setError(status === 409 ? 'Someone else changed these allergies. Use Refresh visit, check the list, then try again.'
        : status === 400 ? 'Use letters, numbers and simple punctuation, 2 to 60 characters for each allergy.'
          : status === 403 ? 'You do not have access to change this patient’s allergies.'
            : 'Could not confirm the save. Use Refresh visit to check before trying again.');
    } finally { setBusy(false); }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const list = parseAllergyInput(text);
    if (list.length === 0) { setError('Type at least one allergy, or choose “No known allergies”.'); return; }
    if (list.length > 10 || list.some((item) => item.length < 2 || item.length > 60)) { setError('Enter up to 10 allergies, each 2 to 60 characters.'); return; }
    void save(list);
  }

  return <div className="allergy-editor">
    <AllergyBanner allergies={allergies} />
    {!open ? <button type="button" className="workflow-link" disabled={disabled} onClick={() => { setText((allergies ?? []).join(', ')); setError(''); setOpen(true); }}>{allergies ? 'Edit allergies' : 'Record allergies'}</button>
      : <form className="allergy-form" onSubmit={submit} aria-busy={busy}>
        <label>Allergies, separated by commas<input value={text} onChange={(event) => setText(event.target.value)} autoFocus autoComplete="off" maxLength={620} placeholder="e.g. Penicillin, peanuts" disabled={busy} /></label>
        <div className="allergy-actions">
          <button type="submit" className="workflow-action" disabled={busy}>{busy ? 'Saving…' : 'Save allergies'}</button>
          <button type="button" className="workflow-link" disabled={busy} onClick={() => { if (!allergies?.length || window.confirm(`Remove ${allergies.join(', ')} and record no known allergies?`)) void save([]); }}>No known allergies</button>
          <button type="button" className="workflow-link" disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
        </div>
      </form>}
    {error && <p className="workflow-error" role="alert">{error}</p>}
  </div>;
}
