import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { ClinicRole } from './api';
import { addConsultationCharge, BillingApiError, checkInAppointment, listBillingEpisodes, type Episode } from './billingApi';
import { formatPaise, rupeesToPaise } from './billingMoney';
import { ClinicHoursError, closedOn, getClinicHours, hoursLabel, slotLabel, slotsFor, type ClinicHours } from './clinicHours';
import { parseAllergyInput } from './allergyCheck';
import {
  createAppointment, getAppointments, getDoctors, pilotDateToday, slotHasEnded, slotToIso,
  registerPatient, searchPatients, WorkflowApiError,
  type Appointment, type BookingSource, type Doctor, type Patient, type PatientSex,
} from './workflowApi';

interface Props {
  clinicSlug: string;
  csrfToken: string;
  role: ClinicRole;
  onSessionLost: () => void;
  onPendingChange?: (pending: boolean) => void;
  prefill?: { patientName: string; doctorId: string; date: string; purpose: string; token: number } | null;
}

const CAN_BOOK = new Set<ClinicRole>(['clinic_admin', 'receptionist', 'nurse']);
const CAN_READ = CAN_BOOK;
const SEX_LABELS: Record<PatientSex, string> = { female: 'Female', male: 'Male', other: 'Other', undisclosed: 'Prefer not to say' };

function timeLabel(startAt: string): string {
  return new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(startAt));
}

function errorMessage(error: unknown, action: 'load' | 'search' | 'register' | 'book'): string {
  if (error instanceof WorkflowApiError) {
    if (error.status === 400) return 'Please check the details and try again.';
    if (error.status === 429) return 'Too many requests. Wait a moment and try again.';
    if (error.status === 503) return 'The clinic service is temporarily unavailable. Try again shortly.';
  }
  if (action === 'book') return 'Could not confirm whether the booking was saved. Check the queue before trying again.';
  if (action === 'register') return 'Could not confirm whether the patient was saved. Search before trying again.';
  return 'The clinic workflow could not be loaded. Please retry.';
}

function WorkflowDesk({ clinicSlug, csrfToken, role, onSessionLost, onPendingChange, prefill }: Props) {
  const canBook = CAN_BOOK.has(role);
  const canConfirmFee = role === 'clinic_admin' || role === 'receptionist';
  const [accessDenied, setAccessDenied] = useState(false);
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [doctorsLoading, setDoctorsLoading] = useState(true);
  const [doctorsError, setDoctorsError] = useState('');
  const [doctorReload, setDoctorReload] = useState(0);
  const [selectedDoctorId, setSelectedDoctorId] = useState('');
  const [date, setDate] = useState(pilotDateToday);
  const [queue, setQueue] = useState<Appointment[]>([]);
  const [queueLoading, setQueueLoading] = useState(true);
  const [queueError, setQueueError] = useState('');
  const [queueReload, setQueueReload] = useState(0);
  const [mode, setMode] = useState<'search' | 'register'>('search');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Patient[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const searchController = useRef<AbortController | null>(null);
  const [searchError, setSearchError] = useState('');
  const [searched, setSearched] = useState(false);
  const [selectedPatient, setSelectedPatient] = useState<Patient | null>(null);
  const [contactPatient, setContactPatient] = useState<Patient | null>(null);
  const [registeredPatientId, setRegisteredPatientId] = useState<string | null>(null);
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [ageYears, setAgeYears] = useState('');
  const [sex, setSex] = useState<PatientSex | ''>('');
  const [allergyText, setAllergyText] = useState('');
  const [noAllergies, setNoAllergies] = useState(false);
  const [email, setEmail] = useState('');
  const [registering, setRegistering] = useState(false);
  const [registerError, setRegisterError] = useState('');
  const [time, setTime] = useState('');
  const [source, setSource] = useState<BookingSource | ''>('');
  const [booking, setBooking] = useState(false);
  const [bookingError, setBookingError] = useState('');
  const [bookingSuccess, setBookingSuccess] = useState('');
  const [nowMs, setNowMs] = useState(Date.now);
  const [feeRupees, setFeeRupees] = useState('');
  const [billingEpisodes, setBillingEpisodes] = useState<Episode[]>([]);
  const [billingEpisodesLoading, setBillingEpisodesLoading] = useState(false);
  const [billingEpisodesError, setBillingEpisodesError] = useState('');
  const [feeChoice, setFeeChoice] = useState<{ visit: Appointment; action: 'check_in' | 'add_fee' } | null>(null);
  const [feeConfirmed, setFeeConfirmed] = useState(false);
  const [feePending, setFeePending] = useState(false);
  const [feeBlocked, setFeeBlocked] = useState(false);
  const [feeError, setFeeError] = useState('');
  const [feeSuccess, setFeeSuccess] = useState('');

  const [hours, setHours] = useState<ClinicHours | null>(null);
  const [hoursState, setHoursState] = useState<'loading' | 'ready' | 'failed'>('loading');
  useEffect(() => {
    const controller = new AbortController();
    setHoursState('loading');
    void getClinicHours(clinicSlug, controller.signal).then((value) => { if (!controller.signal.aborted) { setHours(value); setHoursState('ready'); } })
      .catch((error: unknown) => { if (controller.signal.aborted) return; if (error instanceof ClinicHoursError && error.status === 401) onSessionLost(); else setHoursState('failed'); });
    return () => controller.abort();
  }, [clinicSlug, doctorReload]);
  const slotOptions = useMemo(() => slotsFor(hours, date).map((slot) => {
    const startAt = slotToIso(date, slot);
    return { slot, ended: Boolean(startAt && slotHasEnded(startAt, nowMs)) };
  }), [hours, date, nowMs]);
  const selectedSlotEnded = slotOptions.some((option) => option.slot === time && option.ended);
  const allSlotsEnded = slotOptions.every((option) => option.ended);

  useEffect(() => () => searchController.current?.abort(), []);
  const [followUpNote, setFollowUpNote] = useState<string | null>(null);
  const appliedPrefill = useRef(0);
  useEffect(() => {
    if (!prefill || !canBook || doctorsLoading || appliedPrefill.current === prefill.token) return;
    appliedPrefill.current = prefill.token;
    setMode('search'); setQuery(prefill.patientName); setDate(prefill.date); setTime(''); setSource('phone');
    if (doctors.some((doctor) => doctor.id === prefill.doctorId)) setSelectedDoctorId(prefill.doctorId);
    setFollowUpNote(`Follow-up booking for ${prefill.patientName} on ${prefill.date}${prefill.purpose ? ` (${prefill.purpose})` : ''}. Pick the right patient below, choose a time, then book.`);
    void runSearch(prefill.patientName);
  }, [prefill, canBook, doctorsLoading, doctors]);
  useEffect(() => { onPendingChange?.(booking || registering || feePending); }, [booking, registering, feePending, onPendingChange]);
  useEffect(() => () => onPendingChange?.(false), [onPendingChange]);
  useEffect(() => {
    const interval = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(interval);
  }, []);

  function handleAccessError(error: unknown): boolean {
    if (!(error instanceof WorkflowApiError)) return false;
    if (error.status === 401) { onSessionLost(); return true; }
    if (error.status === 403) {
      setAccessDenied(true);
      setDoctors([]);
      setQueue([]);
      setResults([]);
      setSelectedPatient(null);
      setContactPatient(null);
      setRegisteredPatientId(null);
      return true;
    }
    return false;
  }

  useEffect(() => {
    const controller = new AbortController();
    setDoctorsLoading(true);
    setDoctorsError('');
    void getDoctors(clinicSlug, controller.signal).then((items) => {
      if (!controller.signal.aborted) setDoctors(items);
    }).catch((error: unknown) => {
      if (!controller.signal.aborted && !handleAccessError(error)) setDoctorsError(errorMessage(error, 'load'));
    }).finally(() => { if (!controller.signal.aborted) setDoctorsLoading(false); });
    return () => controller.abort();
  }, [clinicSlug, doctorReload]);

  useEffect(() => {
    const controller = new AbortController();
    setQueue([]);
    setQueueLoading(true);
    setQueueError('');
    void getAppointments(clinicSlug, date, controller.signal).then((items) => {
      if (!controller.signal.aborted) setQueue(items);
    }).catch((error: unknown) => {
      if (!controller.signal.aborted && !handleAccessError(error)) setQueueError(errorMessage(error, 'load'));
    }).finally(() => { if (!controller.signal.aborted) setQueueLoading(false); });
    return () => controller.abort();
  }, [clinicSlug, date, queueReload]);

  useEffect(() => {
    if (!canConfirmFee) return;
    const controller = new AbortController();
    setBillingEpisodes([]); setBillingEpisodesError(''); setBillingEpisodesLoading(true);
    void listBillingEpisodes(clinicSlug, date, controller.signal).then((items) => {
      if (!controller.signal.aborted) { setBillingEpisodes(items); setFeeBlocked(false); }
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      if (error instanceof BillingApiError && error.status === 401) onSessionLost();
      else setBillingEpisodesError('Billing records could not be checked. Fee actions are unavailable until you refresh the queue.');
    }).finally(() => { if (!controller.signal.aborted) setBillingEpisodesLoading(false); });
    return () => controller.abort();
  }, [clinicSlug, canConfirmFee, date, queueReload]);

  function handleSearch(event: FormEvent<HTMLFormElement>) { event.preventDefault(); void runSearch(query); }
  async function runSearch(text: string) {
    if (text.trim().length < 2) return;
    setBookingError('');
    setBookingSuccess('');
    setResults([]);
    setSelectedPatient(null);
    setRegisteredPatientId(null);
    setSearched(false);
    setSearchError('');
    setSearchLoading(true);
    searchController.current?.abort();
    const controller = new AbortController();
    searchController.current = controller;
    try {
      const found = await searchPatients(clinicSlug, text, csrfToken, controller.signal);
      if (!controller.signal.aborted) { setResults(found); setSearched(true); }
    } catch (error) {
      if (!controller.signal.aborted && !handleAccessError(error)) setSearchError(errorMessage(error, 'search'));
    } finally { if (!controller.signal.aborted) setSearchLoading(false); }
  }

  function startNewRegistration(contact: Patient | null = null) {
    searchController.current?.abort();
    setSearchLoading(false);
    setMode('register');
    setSelectedPatient(null);
    setRegisteredPatientId(null);
    setContactPatient(contact);
    setFullName('');
    setPhone(contact?.phone ?? '');
    setAgeYears('');
    setSex('');
    setEmail(''); setAllergyText(''); setNoAllergies(false);
    setSearchError('');
    setRegisterError('');
    setBookingError('');
    setBookingSuccess('');
  }

  async function handleRegister(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canBook || registering) return;
    const age = Number(ageYears);
    if (!Number.isInteger(age) || age < 0 || age > 120) {
      setRegisterError('Enter an age in whole years between 0 and 120.');
      return;
    }
    if (!sex) { setRegisterError('Select a sex value, including “Prefer not to say” if appropriate.'); return; }
    const allergyList = parseAllergyInput(allergyText);
    if (noAllergies && allergyList.length > 0) { setRegisterError('Clear the allergy list or untick “No known allergies”.'); return; }
    if (allergyList.length > 10 || allergyList.some((item) => item.length < 2 || item.length > 60)) { setRegisterError('Enter up to 10 allergies, each 2 to 60 characters.'); return; }
    setRegistering(true);
    setRegisterError('');
    try {
      const patient = await registerPatient(clinicSlug, {
        fullName: fullName.trim(), phone: phone.trim(), ageYears: age, sex,
        ...(email.trim() ? { email: email.trim() } : {}),
        ...(noAllergies ? { allergies: [] } : allergyList.length ? { allergies: allergyList } : {}),
        ...(contactPatient ? { contactPatientId: contactPatient.id } : {}),
      }, csrfToken);
      setSelectedPatient(patient);
      setRegisteredPatientId(patient.id);
      setBookingError('');
      setBookingSuccess('');
      setMode('search');
      setQuery('');
      setResults([]);
      setSearched(false);
      setContactPatient(null);
      setFullName(''); setPhone(''); setAgeYears(''); setSex(''); setEmail(''); setAllergyText(''); setNoAllergies(false);
    } catch (error) {
      if (!handleAccessError(error)) setRegisterError(error instanceof WorkflowApiError && error.status === 400 && contactPatient
        ? 'Registration was rejected. Check the details and search for the shared contact again; its number or clinic record may have changed.'
        : errorMessage(error, 'register'));
    } finally { setRegistering(false); }
  }

  async function handleBooking(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBookingSuccess('');
    if (!canBook || !selectedPatient || !source || booking || queueLoading || queueError || doctorsLoading || doctorsError) return;
    const startAt = slotToIso(date, time);
    if (!startAt) { setBookingError('Choose a time inside the clinic hours.'); return; }
    if (slotHasEnded(startAt)) {
      setBookingError('This slot has already ended. Choose a future date and time.');
      return;
    }
    setBooking(true);
    setBookingError('');
    setBookingSuccess('');
    try {
      const appointment = await createAppointment(clinicSlug, {
        patientId: selectedPatient.id, doctorId: selectedDoctorId, startAt, source,
      }, csrfToken);
      setBookingSuccess(`${source === 'walk_in' ? 'Walk-in checked in' : 'Phone appointment booked'} for ${selectedPatient.fullName} at ${timeLabel(startAt)}. Server status: ${appointment.status}.${source === 'walk_in' ? ' Reception or the assigned doctor can enter this visit’s consultation fee.' : ''}`);
      setTime('');
      setQueueReload((value) => value + 1);
    } catch (error) {
      if (!handleAccessError(error)) {
        if (error instanceof WorkflowApiError && error.status === 400 && slotHasEnded(startAt)) {
          setBookingError('This slot has already ended. Choose a future date and time.');
        } else if (error instanceof WorkflowApiError && error.status === 409) {
          setBookingError('This doctor’s slot was just taken. Choose another 30-minute slot.');
          setQueueReload((value) => value + 1);
        } else {
          setBookingError(errorMessage(error, 'book'));
        }
      }
    } finally { setBooking(false); }
  }

  function chooseFeeAction(visit: Appointment, action: 'check_in' | 'add_fee') {
    setFeeChoice({ visit, action }); setFeeRupees(''); setFeeConfirmed(false); setFeeError(''); setFeeSuccess('');
  }
  async function confirmArrivalOrFee() {
    if (!feeChoice || !feeConfirmed || feePending || feeBlocked || billingEpisodesLoading || billingEpisodesError) return;
    const amountPaise = feeChoice.action === 'add_fee' ? rupeesToPaise(feeRupees) : null;
    if (feeChoice.action === 'add_fee' && (!amountPaise || amountPaise > 100_000_000)) { setFeeError('Enter a consultation fee from ₹0.01 to ₹10,00,000.00.'); return; }
    const operationId = globalThis.crypto?.randomUUID?.();
    if (!operationId) { setFeeError('This browser cannot create a safe operation ID. No fee action was submitted.'); return; }
    setFeePending(true); setFeeError(''); setFeeSuccess('');
    try {
      const selected = { appointmentId: feeChoice.visit.id, clinicDate: date };
      if (feeChoice.action === 'check_in') await checkInAppointment(clinicSlug, selected, operationId, csrfToken);
      else await addConsultationCharge(clinicSlug, selected, billingEpisodes.find((episode) => episode.appointmentId === selected.appointmentId)?.revision ?? 0, amountPaise!, operationId, csrfToken);
      setFeeSuccess(feeChoice.action === 'check_in' ? 'Patient checked in. Consultation fee can be added by reception or the assigned doctor.' : 'The entered consultation fee is now visible in Billing.');
      setFeeChoice(null); setFeeConfirmed(false); setQueueReload((value) => value + 1);
    } catch (error) {
      if (error instanceof BillingApiError && error.status === 401) onSessionLost();
      else {
        setFeeBlocked(true); setFeeConfirmed(false);
        setFeeError(error instanceof BillingApiError && error.status === 409
          ? 'The visit or fee changed, or the fee was already posted. Refresh the queue and bill before another action.'
          : error instanceof BillingApiError && error.status === 400
            ? 'The clinic rejected this arrival or fee action. Check the visit details and refresh the queue.'
            : error instanceof BillingApiError && error.status === 403
              ? 'This staff account or clinic is not allowed to perform this action.'
              : 'The outcome could not be confirmed. Refresh the queue and Billing tab before trying again; do not repeat this action blindly.');
      }
    } finally { setFeePending(false); }
  }

  if (accessDenied) return <section className="workflow-access" role="alert"><h3>Workflow access unavailable</h3><p>Your role or this clinic’s enabled modules do not allow this workflow. Contact your clinic administrator.</p></section>;

  return (
    <div className="workflow">
      <div className="workflow-intro"><div><span className="eyebrow">DAILY CLINIC FLOW</span><h3>Patients and appointments</h3><p>Register or find a patient, then coordinate a 30-minute visit with a doctor.</p></div><span className="workflow-pilot">Synthetic pilot only</span></div>
      {hoursState === 'failed' ? <p className="workflow-error" role="alert">Clinic hours could not be loaded, so visits cannot be booked. <button type="button" className="workflow-link" onClick={() => setDoctorReload((value) => value + 1)}>Try again</button></p>
        : hoursState === 'ready' && !hours ? <p className="workflow-error" role="alert">Clinic hours are not set yet, so visits cannot be booked. {role === 'clinic_admin' ? 'Set them in Doctors & hours.' : 'Ask your clinic admin to set them in Doctors & hours.'}</p>
          : <p className="workflow-notice">{hours ? `Clinic hours: ${hoursLabel(hours)}.` : 'Loading clinic hours…'} Do not use real patient data yet.</p>}

      <div className="workflow-grid">
        <section className="workflow-card" aria-labelledby="patient-heading">
          <div className="workflow-card-head"><div><span className="workflow-step">01</span><h4 id="patient-heading">Find a patient</h4></div><p>Staff enter details for both phone bookings and walk-ins.</p></div>
          {followUpNote && <p className="workflow-notice" role="status">{followUpNote}</p>}
          {canBook && <div className="workflow-switch" role="group" aria-label="Patient action"><button type="button" className={mode === 'search' ? 'is-active' : ''} onClick={() => { setMode('search'); setRegisterError(''); }} disabled={registering || booking}>Search existing</button><button type="button" className={mode === 'register' ? 'is-active' : ''} onClick={() => startNewRegistration()} disabled={registering || booking}>Register new</button></div>}
          {mode === 'search' || !canBook ? <>
            <form className="workflow-form workflow-search" onSubmit={handleSearch}>
              <label htmlFor="patient-query">Patient name or phone</label>
              <div className="workflow-inline"><input id="patient-query" type="search" autoComplete="off" value={query} onChange={(event) => { searchController.current?.abort(); setSearchLoading(false); setQuery(event.target.value); setResults([]); setSearched(false); setSelectedPatient(null); setRegisteredPatientId(null); setBookingError(''); setBookingSuccess(''); }} placeholder="Enter at least 2 characters" minLength={2} required disabled={booking} /><button type="submit" disabled={searchLoading || booking || query.trim().length < 2}>{searchLoading ? 'Searching…' : 'Search'}</button></div>
            </form>
            {searchError && <p className="workflow-error" role="alert">{searchError}</p>}
            {searched && results.length === 0 && <p className="workflow-empty" role="status">No matching patients found. {canBook ? 'Register a new patient if needed.' : ''}</p>}
            {results.length > 0 && <><p className="workflow-hint">Several patients may share one contact number. Check the patient ID before booking.</p><div className="patient-results" role="region" aria-label="Patient search results">{results.map((patient) => <div className="patient-result" key={patient.id}><div><strong>{patient.fullName}</strong><span>{patient.phone} · {patient.ageYears} years at registration · {SEX_LABELS[patient.sex]}</span><span className="patient-allergy-line">{patient.allergies === null ? 'Allergies: not recorded' : patient.allergies.length === 0 ? 'Allergies: none known' : `Allergies: ${patient.allergies.join(', ')}`}</span><small className="patient-id">Patient ID: <code>{patient.id}</code></small></div>{canBook && <div className="patient-result-actions"><button type="button" aria-label={`Select patient ${patient.fullName}, ID ${patient.id}`} onClick={() => { setSelectedPatient(patient); setRegisteredPatientId(null); setBookingError(''); setBookingSuccess(''); }} disabled={booking || selectedPatient?.id === patient.id}>{selectedPatient?.id === patient.id ? 'Selected' : 'Select for visit'}</button><button type="button" aria-label={`Use ${patient.fullName}'s contact phone for another patient`} onClick={() => startNewRegistration(patient)} disabled={booking}>Use contact for new patient</button></div>}</div>)}</div></>}
            {selectedPatient && canBook && <div className="workflow-selected" role="status"><strong>{registeredPatientId === selectedPatient.id ? 'New patient registered and selected' : 'Selected patient'}: {selectedPatient.fullName}</strong><span className="patient-id">Patient ID: <code>{selectedPatient.id}</code></span><small>Bookings use this patient ID; a shared phone number does not merge records.</small></div>}
          </> : <form className="workflow-form workflow-register" onSubmit={handleRegister} aria-busy={registering}>
            <p className="workflow-hint">Create a separate patient record, including for a child or another person who uses an existing contact number. Search and choose “Use contact for new patient” to link that number.</p>
            {contactPatient && <div className="workflow-contact-source" role="status"><div><strong>Using contact phone from {contactPatient.fullName}</strong><span className="patient-id">Existing patient ID: <code>{contactPatient.id}</code></span><span>Only the phone number is copied. No email, medical details, or relationship is copied.</span></div><button type="button" className="workflow-link" onClick={() => { setContactPatient(null); setPhone(''); setRegisterError(''); }} disabled={registering}>Use a different phone</button></div>}
            <div className="workflow-fields"><label>Full name<input value={fullName} onChange={(event) => setFullName(event.target.value)} autoComplete="off" maxLength={120} required disabled={registering} /></label><label>Contact phone number<input type="tel" value={phone} onChange={(event) => setPhone(event.target.value)} autoComplete="off" maxLength={25} required disabled={registering} readOnly={!!contactPatient} /></label><label>Age in years<input type="number" min="0" max="120" step="1" value={ageYears} onChange={(event) => setAgeYears(event.target.value)} required disabled={registering} /></label><label>Sex<select value={sex} onChange={(event) => setSex(event.target.value as PatientSex | '')} required disabled={registering}><option value="" disabled>Choose one</option><option value="female">Female</option><option value="male">Male</option><option value="other">Other</option><option value="undisclosed">Prefer not to say</option></select></label><label className="workflow-span">Email <span className="workflow-optional">optional</span><input type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="off" maxLength={254} disabled={registering} /></label><label className="workflow-span">Known allergies <span className="workflow-optional">optional, separate with commas</span><input value={allergyText} onChange={(event) => setAllergyText(event.target.value)} autoComplete="off" maxLength={400} placeholder="For example: Penicillin, Peanut oil" disabled={registering || noAllergies} /></label><label className="workflow-span workflow-check"><input type="checkbox" checked={noAllergies} onChange={(event) => setNoAllergies(event.target.checked)} disabled={registering} /> No known allergies (asked and confirmed)</label></div>
            {registerError && <p className="workflow-error" role="alert">{registerError}</p>}
            <button className="workflow-action" type="submit" disabled={registering}>{registering ? 'Saving patient…' : 'Register and select patient'}</button>
          </form>}
        </section>

        <section className="workflow-card" aria-labelledby="booking-heading">
          <div className="workflow-card-head"><div><span className="workflow-step">02</span><h4 id="booking-heading">{canBook ? 'Book a visit' : 'Doctor roster'}</h4></div><p>{canBook ? 'Choose a doctor and request a slot. The server confirms conflicts.' : 'View doctors and the date queue.'}</p></div>
          {doctorsLoading ? <p className="workflow-muted" role="status">Loading doctors…</p> : doctorsError ? <div role="alert"><p className="workflow-error">{doctorsError}</p><button className="workflow-link" type="button" onClick={() => setDoctorReload((value) => value + 1)}>Retry doctor list</button></div> : doctors.length === 0 ? <p className="workflow-empty">{role === 'clinic_admin' ? 'No doctors yet. Add one in Doctors & hours.' : 'No doctors yet. Ask your clinic admin to add one.'}</p> : canBook ? <form className="workflow-form workflow-book" onSubmit={handleBooking} aria-busy={booking}>
            {selectedPatient && <div className="workflow-book-patient"><strong>Booking for {selectedPatient.fullName}</strong><span className="patient-id">Patient ID: <code>{selectedPatient.id}</code></span></div>}
            <label>Doctor<select value={selectedDoctorId} onChange={(event) => { setSelectedDoctorId(event.target.value); setBookingError(''); setBookingSuccess(''); }} required disabled={booking}><option value="">Choose a doctor</option>{doctors.map((doctor) => <option value={doctor.id} key={doctor.id}>{doctor.displayName}</option>)}</select></label>
            <label>Visit date<input type="date" value={date} onChange={(event) => { setDate(event.target.value); setTime(''); setBookingError(''); setBookingSuccess(''); }} required disabled={booking} /></label>
            <label>30-minute start time<select value={time} onChange={(event) => { setTime(event.target.value); setBookingError(''); setBookingSuccess(''); }} required disabled={booking}><option value="">Choose a time</option>{slotOptions.map(({ slot, ended }) => <option value={slot} key={slot} disabled={ended}>{slotLabel(slot)}{ended ? ' — ended' : ''}</option>)}</select></label>
            <fieldset className="workflow-source"><legend>How did the patient arrive?</legend><label><input type="radio" name="source" value="phone" checked={source === 'phone'} onChange={() => { setSource('phone'); setBookingError(''); setBookingSuccess(''); }} required disabled={booking} /> Phone booking</label><label><input type="radio" name="source" value="walk_in" checked={source === 'walk_in'} onChange={() => { setSource('walk_in'); setBookingError(''); setBookingSuccess(''); }} required disabled={booking} /> Walk-in check-in</label></fieldset>
            <p className="workflow-hint">{hours && date && closedOn(hours, date) ? 'The clinic is closed on this day. Choose another date.' : !hours ? 'Times appear once the clinic hours are available.' : allSlotsEnded ? 'All slots on this date have ended. Choose a future date.' : 'Ended slots are disabled. Remaining times are requests, not guaranteed availability; the clinic service prevents double-booking.'}</p>
            {selectedSlotEnded && <p className="workflow-error" role="alert">The selected slot has ended. Choose a later time.</p>}
            {bookingError && <p className="workflow-error" role="alert">{bookingError}</p>}
            {bookingSuccess && <p className="workflow-success" role="status">{bookingSuccess}</p>}
            <button className="workflow-action" type="submit" disabled={!selectedPatient || !selectedDoctorId || !time || selectedSlotEnded || !source || booking || queueLoading || !!queueError}>{booking ? 'Saving visit…' : source === 'walk_in' ? 'Check in walk-in' : 'Book phone appointment'}</button>
            {!selectedPatient && <p className="workflow-hint">Select or register a patient first.</p>}
            {queueError && <p className="workflow-hint">Reload the queue before booking.</p>}
          </form> : <ul className="workflow-doctors">{doctors.map((doctor) => <li key={doctor.id}>{doctor.displayName}</li>)}</ul>}
        </section>
      </div>

      <section className="workflow-card workflow-queue" aria-labelledby="queue-heading"><div className="workflow-card-head workflow-queue-head"><div><span className="workflow-step">03</span><h4 id="queue-heading">Date queue</h4><p>Bookings and walk-ins recorded for this clinic day.</p></div><div className="workflow-queue-controls"><label>Date<input type="date" value={date} onChange={(event) => { setDate(event.target.value); setFeeChoice(null); setFeeConfirmed(false); }} disabled={feePending} /></label><button className="workflow-link" type="button" onClick={() => { setFeeChoice(null); setFeeConfirmed(false); setQueueReload((value) => value + 1); }} disabled={queueLoading || feePending}>Refresh queue</button></div></div>
        {billingEpisodesError && <p role="alert" className="workflow-error">{billingEpisodesError}</p>}
        {queueLoading ? <p className="workflow-muted" role="status">Loading queue…</p> : queueError ? <p className="workflow-error" role="alert">{queueError}</p> : queue.length === 0 ? <p className="workflow-empty" role="status">No visits on {date}. Bookings and walk-ins will appear here.</p> : <div className="workflow-table-wrap"><table className="workflow-table"><caption>Appointments for {date}, Asia/Kolkata</caption><thead><tr><th scope="col">Time</th><th scope="col">Patient</th><th scope="col">Doctor</th><th scope="col">Source</th><th scope="col">Status</th>{canConfirmFee && <th scope="col">Arrival / fee</th>}</tr></thead><tbody>{queue.map((visit) => {
          const episode = billingEpisodes.find((item) => item.appointmentId === visit.id);
          const action = episode?.consultationTotalPaise ? null : visit.status === 'booked' ? 'check_in' : visit.status === 'checked_in' ? 'add_fee' : null;
          return <tr key={visit.id}><td>{timeLabel(visit.startAt)}</td><td>{visit.patientName}</td><td>{visit.doctorName}</td><td>{visit.source === 'walk_in' ? 'Walk-in' : 'Phone'}</td><td><span className="workflow-status">{visit.status.replaceAll('_', ' ')}</span></td>{canConfirmFee && <td>{action ? <button type="button" className="workflow-link" disabled={billingEpisodesLoading || !!billingEpisodesError || feePending || feeBlocked} onClick={() => chooseFeeAction(visit, action)}>{action === 'check_in' ? 'Check in' : 'Add consultation fee'}</button> : episode?.consultationTotalPaise ? formatPaise(episode.consultationTotalPaise) : '—'}</td>}</tr>;
        })}</tbody></table></div>}
        {feeChoice && canConfirmFee && <div className="workflow-fee-confirm"><h5>{feeChoice.action === 'check_in' ? 'Confirm patient arrival' : 'Add consultation fee'}</h5><p><strong>{feeChoice.visit.patientName}</strong> · {feeChoice.visit.doctorName} · {timeLabel(feeChoice.visit.startAt)}</p>
          {feeChoice.action === 'add_fee' ? <><p>Enter the fee for this visit. Reception and the assigned doctor share the same saved amount.</p><label>Consultation fee (₹)<input inputMode="decimal" value={feeRupees} onChange={(event) => { setFeeRupees(event.target.value); setFeeConfirmed(false); }} placeholder="0.00" disabled={feePending} /></label></> : <p>This marks the patient as arrived. Add the consultation fee separately when it is known.</p>}
          <label><input type="checkbox" checked={feeConfirmed} onChange={(event) => setFeeConfirmed(event.target.checked)} disabled={feePending} /> {feeChoice.action === 'check_in' ? 'I confirm this patient has arrived.' : 'I confirm this fee for the selected visit.'}</label><div className="workflow-fee-actions"><button type="button" className="workflow-action" disabled={!feeConfirmed || feePending || feeBlocked || billingEpisodesLoading || !!billingEpisodesError} onClick={() => void confirmArrivalOrFee()}>{feePending ? 'Saving…' : feeChoice.action === 'check_in' ? 'Confirm check-in' : 'Save consultation fee'}</button><button type="button" className="workflow-link" onClick={() => { setFeeChoice(null); setFeeConfirmed(false); }} disabled={feePending}>Cancel</button></div></div>}
        {feeError && <p className="workflow-error" role="alert">{feeError}</p>}{feeSuccess && <p className="workflow-success" role="status">{feeSuccess}</p>}
      </section>
    </div>
  );
}

export default function Workflow(props: Props) {
  if (!CAN_READ.has(props.role)) return <section className="workflow-access" role="status"><h3>No clinic workflow access</h3><p>Patient intake and appointments are available to authorized clinic staff. Contact your clinic administrator if you need access.</p></section>;
  return <WorkflowDesk {...props} />;
}
