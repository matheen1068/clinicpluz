import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ApiError,
  getClinicBootstrap,
  getStaffSession,
  signIn,
  setNewPassword,
  requestPasswordReset,
  confirmPasswordReset,
  signOut,
  type ClinicBootstrap,
  type ClinicRole,
  type StaffSession,
} from './api';
import { clinicLinkFromInvite, resolveClinicContext, inviteFromHash, shortUsername } from './tenant';
import Workflow from './Workflow';
import Consultation from './Consultation';
import PrescriptionHandoff from './PrescriptionHandoff';
import Billing from './Billing';
import Daybook from './Daybook';
import type { BookingPrefill } from './ReceptionRxActions';
import Dashboard from './Dashboard';
import ClinicProfile from './ClinicProfile';
import Doctors from './Doctors';
import { ClinicProfileApiError, getClinicProfile, type ClinicProfile as ClinicProfileRecord } from './clinicProfileApi';

type ClinicModule = 'dashboard' | 'reception' | 'vitals' | 'consultation' | 'prescriptions' | 'billing' | 'daybook' | 'profile' | 'doctors';

type View =
  | { kind: 'checking' }
  | { kind: 'invalid-host' }
  | { kind: 'closed' }
  | { kind: 'unavailable'; previewAllowed: boolean }
  | { kind: 'sign-in'; bootstrap: ClinicBootstrap }
  | { kind: 'signed-in'; bootstrap: ClinicBootstrap; session: StaffSession };

const ROLE_LABELS: Record<ClinicRole, string> = {
  clinic_admin: 'Clinic admin',
  doctor: 'Doctor',
  receptionist: 'Receptionist',
  nurse: 'Nurse',
  lab_tech: 'Lab technician',
  billing: 'Billing staff',
  pharmacist: 'Pharmacist',
};

const inviteLink = clinicLinkFromInvite(window.location.pathname, window.location.hash);
if (inviteLink) window.location.replace(inviteLink);
const invite = inviteLink ? { username: '', oneTimePassword: '' } : inviteFromHash(window.location.hash);
// Take the one-time password out of the address bar and history straight away.
if (invite.username) window.history.replaceState(null, '', window.location.pathname);

const clinicContext = resolveClinicContext(
  window.location.hostname,
  window.location.pathname,
  import.meta.env.VITE_CLINIC_BASE_DOMAIN,
  import.meta.env.VITE_DEMO_HOSTNAME,
  import.meta.env.DEV,
);
const clinicSlug = clinicContext?.slug ?? null;
const showDesignPreview = import.meta.env.DEV || clinicContext?.mode === 'demo-path';

function ClinicMark({ light = false }: { light?: boolean }) {
  return (
    <span className={`clinic-mark${light ? ' clinic-mark--light' : ''}`} aria-hidden="true">
      <svg viewBox="0 0 40 40" fill="none" focusable="false">
        <path d="M5 20h9l3-8 6 16 3-8h9" stroke="currentColor" strokeWidth="2.7" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  );
}

function ArrowIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
      <path d="M5 12h14m-6-6 6 6-6 6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function EyeIcon({ hidden }: { hidden: boolean }) {
  return hidden ? (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
      <path d="m3 3 18 18M10.6 10.7a2 2 0 0 0 2.7 2.7M8.5 5.5A11.2 11.2 0 0 1 12 5c5 0 9 5 9 7a10.5 10.5 0 0 1-3 3.7M6 7.2C4.1 8.5 3 10.4 3 12c0 2 4 7 9 7 1.5 0 3-.4 4.2-1.1" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ) : (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
      <path d="M3 12s3.6-7 9-7 9 7 9 7-3.6 7-9 7-9-7-9-7Z" stroke="currentColor" strokeWidth="1.7" />
      <circle cx="12" cy="12" r="2.6" stroke="currentColor" strokeWidth="1.7" />
    </svg>
  );
}

function BrandStory() {
  return (
    <aside className="story-panel" aria-label="ClinicPluz">
      <div className="story-orb story-orb--one" />
      <div className="story-orb story-orb--two" />
      <div className="story-content">
        <div className="brand brand--light"><ClinicMark light /><span>Clinic<span className="brand-accent">Pluz</span></span></div>
        <div className="story-main">
          <span className="eyebrow eyebrow--light"><span className="eyebrow-dot" /> Built for the people behind care</span>
          <h1>A calmer clinic day starts here<span className="story-period">.</span></h1>
          <p>One connected workspace for your team—from the first appointment to the final handoff.</p>
          <div className="journey-card" aria-hidden="true">
            <div className="journey-heading"><span className="journey-spark">✳</span> The daily flow</div>
            <div className="journey-line">
              <span className="journey-step"><i>01</i> Welcome</span>
              <span className="journey-connector" />
              <span className="journey-step"><i>02</i> Coordinate</span>
              <span className="journey-connector" />
              <span className="journey-step"><i>03</i> Care</span>
            </div>
          </div>
        </div>
        <p className="story-footer">Made for clinics and small hospitals.</p>
      </div>
    </aside>
  );
}

function SignInForm({ bootstrap, preview = false, onSuccess }: { bootstrap: ClinicBootstrap; preview?: boolean; onSuccess: (bootstrap: ClinicBootstrap, session: StaffSession) => void }) {
  const [username, setUsername] = useState(invite.username);
  const [password, setPassword] = useState(invite.oneTimePassword);
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [view, setView] = useState<'signin' | 'new-password' | 'forgot' | 'reset'>(invite.oneTimePassword ? 'new-password' : 'signin');
  const [newPassword, setNewPasswordValue] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [resetCode, setResetCode] = useState('');
  const [fromInvite, setFromInvite] = useState(!!invite.oneTimePassword);
  const [info, setInfo] = useState(invite.oneTimePassword ? 'Welcome! Choose your own password to start using ClinicPluz.' : '');
  const PASSWORD_RULE = 'At least 12 characters with an uppercase letter, a lowercase letter, a number and a symbol.';

  function describeFailure(caught: unknown, fallback: string): string {
    if (caught instanceof ApiError && caught.code === 'weak_password') return `That password is too weak. ${PASSWORD_RULE}`;
    if (caught instanceof ApiError && caught.code === 'invalid_code') return 'That code is wrong or has expired. Check the latest email, or request a new code.';
    if (caught instanceof ApiError && caught.code === 'not_pending') return 'This account already has a password. Sign in, or use “Forgot password”.';
    if (caught instanceof ApiError && caught.status === 401) return fromInvite ? 'This link has expired or was already used. Ask your clinic admin to send you a new one.' : 'Username or temporary password is incorrect.';
    if (caught instanceof ApiError && caught.status === 403) return 'This page expired. Refresh and try again.';
    if (caught instanceof ApiError && caught.status === 429) return 'Too many attempts. Please wait a few minutes and try again.';
    return fallback;
  }

  async function finishSignIn(result: StaffSession, verifiedBootstrap: ClinicBootstrap) {
    if (!clinicSlug) return;
    const confirmed = await getStaffSession(clinicSlug);
    if (!confirmed || result.clinicSlug !== clinicSlug || confirmed.clinicSlug !== clinicSlug || confirmed.user.id !== result.user.id) {
      throw new ApiError(null, 'The clinic session could not be verified');
    }
    setPassword(''); setNewPasswordValue(''); setConfirmPassword('');
    onSuccess(verifiedBootstrap, confirmed);
  }

  async function handleNewPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !clinicSlug) return;
    if (newPassword !== confirmPassword) { setError('The two new passwords do not match.'); return; }
    setError(''); setBusy(true);
    try {
      const verifiedBootstrap = preview ? await getClinicBootstrap(clinicSlug) : bootstrap;
      const result = await setNewPassword(clinicSlug, shortUsername(username, clinicSlug), password, newPassword, verifiedBootstrap.csrfToken);
      await finishSignIn(result, verifiedBootstrap);
    } catch (caught) {
      setError(describeFailure(caught, 'Could not set your password right now. Please try again.'));
    } finally { setBusy(false); }
  }

  async function handleForgot(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !clinicSlug) return;
    setError(''); setBusy(true);
    try {
      const verifiedBootstrap = preview ? await getClinicBootstrap(clinicSlug) : bootstrap;
      await requestPasswordReset(clinicSlug, shortUsername(username, clinicSlug), verifiedBootstrap.csrfToken);
      setInfo('If that username has access to this clinic, a 6-digit code was emailed to it.');
      setView('reset');
    } catch (caught) {
      setError(describeFailure(caught, 'Could not send a code right now. Please try again.'));
    } finally { setBusy(false); }
  }

  async function handleReset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !clinicSlug) return;
    if (newPassword !== confirmPassword) { setError('The two new passwords do not match.'); return; }
    setError(''); setBusy(true);
    try {
      const verifiedBootstrap = preview ? await getClinicBootstrap(clinicSlug) : bootstrap;
      await confirmPasswordReset(clinicSlug, shortUsername(username, clinicSlug), resetCode.trim(), newPassword, verifiedBootstrap.csrfToken);
      setNewPasswordValue(''); setConfirmPassword(''); setResetCode(''); setPassword('');
      setInfo('Password changed. Sign in with your new password.');
      setView('signin');
    } catch (caught) {
      setError(describeFailure(caught, 'Could not reset your password right now. Please try again.'));
    } finally { setBusy(false); }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !clinicSlug) return;
    setError('');
    setBusy(true);
    try {
      const verifiedBootstrap = preview ? await getClinicBootstrap(clinicSlug) : bootstrap;
      if (verifiedBootstrap.clinic.slug !== clinicSlug) throw new ApiError(null, 'Clinic mismatch');
      const result = await signIn(clinicSlug, shortUsername(username, clinicSlug), password, verifiedBootstrap.csrfToken);
      const confirmed = await getStaffSession(clinicSlug);
      if (!confirmed || result.clinicSlug !== clinicSlug || confirmed.clinicSlug !== clinicSlug ||
          confirmed.user.id !== result.user.id) {
        throw new ApiError(null, 'The clinic session could not be verified');
      }
      setPassword('');
      onSuccess(verifiedBootstrap, confirmed);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409 && caught.code === 'new_password_required') {
        // Keep the temporary password in memory only so the next step can exchange it.
        setError(''); setInfo('Welcome! Choose your own password to finish setting up your account.'); setView('new-password');
        return;
      }
      setPassword('');
      if (caught instanceof ApiError && caught.status === 401) {
        setError('Username or password is incorrect. Please try again.');
      } else if (caught instanceof ApiError && caught.status === 403) {
        setError('Your account does not have access to this clinic. Contact your clinic administrator.');
      } else if (caught instanceof ApiError && caught.status === 429) {
        setError('Too many attempts. Please wait and try again.');
      } else {
        setError('Sign-in is unavailable right now. Please try again shortly.');
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {preview && <p className="preview-banner" role="status">Design preview · Clinic service unavailable, so this identity is unverified. Real sign-in requires the server.</p>}
      <div className="clinic-identity">
        <span className="clinic-avatar" aria-hidden="true">{bootstrap.clinic.displayName.trim().charAt(0).toUpperCase()}</span>
        <div><span className="identity-label">YOUR CLINIC WORKSPACE</span><strong>{bootstrap.clinic.displayName}</strong></div>
        {!preview && <span className="identity-check" title="Clinic verified by service" aria-label="Clinic verified by service">✓</span>}
      </div>
      {view === 'new-password' && <>
        <div className="form-heading"><span className="eyebrow">FIRST SIGN-IN</span><h2>Choose your password</h2><p>{info}</p>{fromInvite && <p>Your username is <strong>{shortUsername(username, clinicSlug ?? '')}</strong>. You need it every time you sign in.</p>}</div>
        <form onSubmit={handleNewPassword} className="login-form" aria-busy={busy}>
          <div className="field"><label htmlFor="new-password">New password</label><input id="new-password" type={showPassword ? 'text' : 'password'} autoComplete="new-password" value={newPassword} onChange={(event) => setNewPasswordValue(event.target.value)} minLength={12} required disabled={busy} /></div>
          <div className="field"><label htmlFor="confirm-password">Confirm new password</label><input id="confirm-password" type={showPassword ? 'text' : 'password'} autoComplete="new-password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} minLength={12} required disabled={busy} /><small>{PASSWORD_RULE}</small></div>
          <label className="show-password"><input type="checkbox" checked={showPassword} onChange={(event) => setShowPassword(event.target.checked)} /> Show passwords</label>
          {error && <p className="form-error" role="alert">{error}</p>}
          <button className="primary-button" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save password and sign in'}{!busy && <ArrowIcon />}</button>
        </form>
        <p className="help-note"><button type="button" className="link-button" onClick={() => { setView('signin'); setFromInvite(false); setPassword(''); setError(''); setInfo(''); }}>Already have a password? Sign in</button></p>
      </>}
      {view === 'forgot' && <>
        <div className="form-heading"><span className="eyebrow">PASSWORD HELP</span><h2>Forgot your password?</h2><p>Enter your username. We email a 6-digit code to the address on your account.</p></div>
        <form onSubmit={handleForgot} className="login-form" aria-busy={busy}>
          <div className="field"><label htmlFor="forgot-username">Username</label><input id="forgot-username" type="text" autoComplete="username" autoCapitalize="none" spellCheck={false} value={username} onChange={(event) => setUsername(event.target.value)} required disabled={busy} /></div>
          {error && <p className="form-error" role="alert">{error}</p>}
          <button className="primary-button" type="submit" disabled={busy || !username.trim()}>{busy ? 'Sending…' : 'Email me a code'}</button>
        </form>
        <p className="help-note"><button type="button" className="link-button" onClick={() => { setView('signin'); setError(''); setInfo(''); }}>Back to sign in</button></p>
      </>}
      {view === 'reset' && <>
        <div className="form-heading"><span className="eyebrow">PASSWORD HELP</span><h2>Enter your code</h2><p>{info}</p></div>
        <form onSubmit={handleReset} className="login-form" aria-busy={busy}>
          <div className="field"><label htmlFor="reset-code">6-digit code</label><input id="reset-code" type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={resetCode} onChange={(event) => setResetCode(event.target.value)} required disabled={busy} /></div>
          <div className="field"><label htmlFor="reset-new">New password</label><input id="reset-new" type={showPassword ? 'text' : 'password'} autoComplete="new-password" value={newPassword} onChange={(event) => setNewPasswordValue(event.target.value)} minLength={12} required disabled={busy} /></div>
          <div className="field"><label htmlFor="reset-confirm">Confirm new password</label><input id="reset-confirm" type={showPassword ? 'text' : 'password'} autoComplete="new-password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} minLength={12} required disabled={busy} /><small>{PASSWORD_RULE}</small></div>
          <label className="show-password"><input type="checkbox" checked={showPassword} onChange={(event) => setShowPassword(event.target.checked)} /> Show passwords</label>
          {error && <p className="form-error" role="alert">{error}</p>}
          <button className="primary-button" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Set new password'}</button>
        </form>
        <p className="help-note"><button type="button" className="link-button" onClick={() => { setView('forgot'); setError(''); }}>Send a new code</button></p>
      </>}
      {view === 'signin' && <>
      <div className="form-heading">
        <span className="eyebrow">STAFF SIGN-IN</span>
        <h2>Welcome back</h2>
        <p>Sign in with your staff credentials to continue.</p>
        {info && <p className="form-info" role="status">{info}</p>}
      </div>
      <form onSubmit={handleSubmit} className="login-form" aria-busy={busy}>
        <div className="field"><label htmlFor="username">Username</label><input id="username" name="username" type="text" autoComplete="username" autoCapitalize="none" spellCheck={false} value={username} onChange={(event) => setUsername(event.target.value)} placeholder="Enter your username" required disabled={busy} /></div>
        <div className="field"><label htmlFor="password">Password</label><div className="password-wrap"><input id="password" name="password" type={showPassword ? 'text' : 'password'} autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Enter your password" required disabled={busy} /><button type="button" className="password-toggle" onClick={() => setShowPassword((visible) => !visible)} aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword} disabled={busy}><EyeIcon hidden={showPassword} /></button></div></div>
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="primary-button" type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in to your clinic'}{!busy && <ArrowIcon />}</button>
      </form>
      <p className="help-note"><button type="button" className="link-button" onClick={() => { setView('forgot'); setError(''); setInfo(''); }}>Forgot password?</button> · New here? Use the button in your invite email.</p>
      </>}
    </>
  );
}

function StatusCard({ kind, onRetry }: { kind: 'checking' | 'invalid-host' | 'closed' | 'unavailable'; onRetry: () => void }) {
  const content = {
    checking: { title: 'Checking your clinic', body: 'We’re securely connecting to your clinic workspace.' },
    'invalid-host': { title: 'Clinic link needed', body: 'Open the sign-in link provided by your clinic administrator.' },
    closed: { title: 'This clinic is not open', body: 'It is closed right now, or the link is not right. Please ask your clinic admin.' },
    unavailable: { title: 'Clinic sign-in is unavailable', body: 'We couldn’t verify this clinic right now. Please check the link or try again shortly.' },
  }[kind];
  return (
    <div className="status-card" role={kind === 'unavailable' || kind === 'closed' ? 'alert' : 'status'}>
      <span className={`status-symbol${kind === 'checking' ? ' status-symbol--loading' : ''}`} aria-hidden="true">{kind === 'checking' ? '↻' : '!'}</span>
      <h2>{content.title}</h2>
      <p>{content.body}</p>
      {(kind === 'unavailable' || kind === 'closed') && <button className="secondary-button" onClick={onRetry} type="button">Try again <ArrowIcon /></button>}
    </div>
  );
}

function SignedInShell({ bootstrap, session, onSignedOut, onUnverified }: { bootstrap: ClinicBootstrap; session: StaffSession; onSignedOut: () => void; onUnverified: () => void }) {
  const [busy, setBusy] = useState(false);
  const [activeModule, setActiveModule] = useState<ClinicModule>(session.user.role === 'doctor' || session.user.role === 'receptionist' || session.user.role === 'clinic_admin' ? 'dashboard' : session.user.role === 'pharmacist' ? 'prescriptions' : 'reception');
  const [consultationDirty, setConsultationDirty] = useState(false);
  const [consultationPending, setConsultationPending] = useState(false);
  const [profileDirty, setProfileDirty] = useState(false);
  const [profilePending, setProfilePending] = useState(false);
  const [clinicDisplayName, setClinicDisplayName] = useState(bootstrap.clinic.displayName);
  const [clinicLogoUrl, setClinicLogoUrl] = useState<string | null>(null);
  const identityRevision = useRef(-1);
  const canDashboard = session.user.role === 'doctor' || session.user.role === 'receptionist' || session.user.role === 'clinic_admin';
  const canReception = session.user.role === 'clinic_admin' || session.user.role === 'receptionist' || session.user.role === 'nurse';
  const canVitals = session.user.role === 'clinic_admin' || session.user.role === 'receptionist' || session.user.role === 'nurse';
  const canConsultation = session.user.role === 'doctor';
  const canPrescriptions = session.user.role === 'clinic_admin' || session.user.role === 'receptionist' || session.user.role === 'pharmacist';
  const canBilling = session.user.role === 'clinic_admin' || session.user.role === 'receptionist';
  // All signed-in staff can inspect clinic contact details; the profile API decides who may edit.
  const canProfile = true;
  const canDoctors = session.user.role === 'clinic_admin';

  useEffect(() => { setActiveModule(session.user.role === 'doctor' || session.user.role === 'receptionist' || session.user.role === 'clinic_admin' ? 'dashboard' : session.user.role === 'pharmacist' ? 'prescriptions' : 'reception'); }, [session.user.role]);
  useEffect(() => {
    const controller = new AbortController();
    void getClinicProfile(session.clinicSlug, controller.signal).then(({ profile }) => {
      if (!controller.signal.aborted) updateIdentity(profile);
    }).catch((caught: unknown) => {
      if (!controller.signal.aborted && caught instanceof ClinicProfileApiError && caught.status === 401) onUnverified();
    });
    return () => controller.abort();
  }, [session.clinicSlug]);

  function updateIdentity(profile: ClinicProfileRecord) {
    if (profile.revision < identityRevision.current) return;
    identityRevision.current = profile.revision;
    setClinicDisplayName(profile.displayName);
    setClinicLogoUrl(profile.logo?.url ?? null);
  }

  const [bookingPrefill, setBookingPrefill] = useState<BookingPrefill | null>(null);
  function bookFollowUp(prefill: Omit<BookingPrefill, 'token'>) {
    if (consultationPending) return;
    setBookingPrefill({ ...prefill, token: Date.now() });
    setActiveModule('reception');
  }
  function selectModule(next: ClinicModule) {
    if (next === activeModule || consultationPending || profilePending ||
        ((activeModule === 'consultation' || activeModule === 'vitals') && consultationDirty &&
          !window.confirm('Leave this visit with unsaved or unverified changes?')) ||
        ((activeModule === 'profile' || activeModule === 'doctors') && profileDirty &&
          !window.confirm('Leave this page with unsaved changes?'))) return;
    setActiveModule(next);
  }

  async function handleSignOut() {
    if (consultationPending || profilePending) return;
    if (consultationDirty && !window.confirm('Leave consultation with unsaved or unverified changes and sign out?')) return;
    if (profileDirty && !window.confirm('Leave clinic details with unsaved changes and sign out?')) return;
    setBusy(true);
    try {
      if (!clinicSlug) throw new ApiError(null, 'Clinic link missing');
      await signOut(clinicSlug, session.csrfToken);
      const remaining = await getStaffSession(clinicSlug);
      if (remaining) throw new ApiError(null, 'Session was not closed');
      onSignedOut();
    } catch {
      onUnverified();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="workspace-shell">
      <header className="workspace-header"><div className="workspace-header-main">{clinicLogoUrl ? <img className="workspace-header-logo" src={clinicLogoUrl} alt="" onError={() => setClinicLogoUrl(null)} /> : <ClinicMark light />}<div><span className="eyebrow">CLINIC WORKSPACE · {session.clinicSlug}</span><h2>{clinicDisplayName}</h2><p className="workspace-subtitle">Signed in as <strong>{session.user.displayName}</strong> <span className={`workspace-role workspace-role--${session.user.role}`}>{ROLE_LABELS[session.user.role]}</span></p></div></div><div className="workspace-header-actions"><span className="session-badge">● Secure session</span><button className="secondary-button" type="button" onClick={handleSignOut} disabled={busy || consultationPending || profilePending}>{busy ? 'Signing out…' : consultationPending || profilePending ? 'Saving…' : 'Sign out'} <ArrowIcon /></button></div></header>
      {(canDashboard || canReception || canVitals || canConsultation || canPrescriptions || canBilling || canProfile) && <nav className="workspace-nav" aria-label="Clinic modules">{canDashboard && <button type="button" aria-current={activeModule === 'dashboard' ? 'page' : undefined} disabled={consultationPending || profilePending} onClick={() => selectModule('dashboard')}>Dashboard</button>}{canReception && <button type="button" aria-current={activeModule === 'reception' ? 'page' : undefined} disabled={consultationPending || profilePending} onClick={() => selectModule('reception')}>Reception</button>}{canVitals && <button type="button" aria-current={activeModule === 'vitals' ? 'page' : undefined} disabled={consultationPending || profilePending} onClick={() => selectModule('vitals')}>Vitals</button>}{canConsultation && <button type="button" aria-current={activeModule === 'consultation' ? 'page' : undefined} disabled={consultationPending || profilePending} onClick={() => selectModule('consultation')}>Consultations</button>}{canPrescriptions && <button type="button" aria-current={activeModule === 'prescriptions' ? 'page' : undefined} disabled={consultationPending || profilePending} onClick={() => selectModule('prescriptions')}>Prescriptions</button>}{canBilling && <button type="button" aria-current={activeModule === 'billing' ? 'page' : undefined} disabled={consultationPending || profilePending} onClick={() => selectModule('billing')}>Billing</button>}{canDashboard && <button type="button" aria-current={activeModule === 'daybook' ? 'page' : undefined} disabled={consultationPending || profilePending} onClick={() => selectModule('daybook')}>Daybook</button>}{canProfile && <button type="button" aria-current={activeModule === 'profile' ? 'page' : undefined} disabled={consultationPending || profilePending} onClick={() => selectModule('profile')}>Clinic details</button>}{canDoctors && <button type="button" aria-current={activeModule === 'doctors' ? 'page' : undefined} disabled={consultationPending || profilePending} onClick={() => selectModule('doctors')}>Doctors & hours</button>}</nav>}
      {activeModule === 'dashboard' && canDashboard && <Dashboard clinicSlug={session.clinicSlug} role={session.user.role as 'doctor' | 'receptionist' | 'clinic_admin'} onSessionLost={onUnverified} />}
      {activeModule === 'reception' && canReception && <Workflow clinicSlug={session.clinicSlug} csrfToken={session.csrfToken} role={session.user.role} onSessionLost={onUnverified} onPendingChange={setConsultationPending} prefill={bookingPrefill} />}
      {activeModule === 'vitals' && canVitals && <Consultation clinicSlug={session.clinicSlug} csrfToken={session.csrfToken} role={session.user.role} onSessionLost={onUnverified} onDirtyChange={setConsultationDirty} onPendingChange={setConsultationPending} />}
      {activeModule === 'consultation' && canConsultation && <Consultation clinicSlug={session.clinicSlug} csrfToken={session.csrfToken} role={session.user.role} onSessionLost={onUnverified} onDirtyChange={setConsultationDirty} onPendingChange={setConsultationPending} />}
      {activeModule === 'prescriptions' && canPrescriptions && <PrescriptionHandoff clinicSlug={session.clinicSlug} csrfToken={session.csrfToken} role={session.user.role === 'pharmacist' ? 'pharmacist' : session.user.role === 'clinic_admin' ? 'clinic_admin' : 'receptionist'} onSessionLost={onUnverified} onPendingChange={setConsultationPending} onBookFollowUp={bookFollowUp} />}
      {activeModule === 'daybook' && canDashboard && <Daybook clinicSlug={session.clinicSlug} clinicName={clinicDisplayName} role={session.user.role as 'doctor' | 'receptionist' | 'clinic_admin'} onSessionLost={onUnverified} />}
      {activeModule === 'billing' && canBilling && <Billing clinicSlug={session.clinicSlug} csrfToken={session.csrfToken} role={session.user.role === 'clinic_admin' ? 'clinic_admin' : 'receptionist'} onSessionLost={onUnverified} onPendingChange={setConsultationPending} />}
      {activeModule === 'profile' && canProfile && <ClinicProfile clinicSlug={session.clinicSlug} csrfToken={session.csrfToken} onSessionLost={onUnverified} onDirtyChange={setProfileDirty} onPendingChange={setProfilePending} onIdentityChange={updateIdentity} />}
      {activeModule === 'doctors' && canDoctors && <Doctors clinicSlug={session.clinicSlug} csrfToken={session.csrfToken} onSessionLost={onUnverified} onDirtyChange={setProfileDirty} onPendingChange={setProfilePending} />}
      {!canDashboard && !canReception && !canVitals && !canConsultation && !canPrescriptions && !canBilling && activeModule !== 'profile' && <section className="workflow-access" role="status"><h3>No clinic modules assigned</h3><p>Contact your clinic administrator for access to an enabled module.</p></section>}
    </div>
  );
}

export default function App() {
  const [view, setView] = useState<View>(clinicSlug ? { kind: 'checking' } : { kind: 'invalid-host' });
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const slug = clinicSlug;
    if (!slug) return;
    let active = true;
    async function initialize(selectedSlug: string) {
      setView({ kind: 'checking' });
      let bootstrapVerified = false;
      try {
        const bootstrap = await getClinicBootstrap(selectedSlug);
        if (bootstrap.clinic.slug !== selectedSlug) throw new ApiError(null, 'Clinic mismatch');
        bootstrapVerified = true;
        const session = await getStaffSession(selectedSlug);
        if (session && session.clinicSlug !== selectedSlug) throw new ApiError(null, 'Clinic mismatch');
        if (active) setView(session ? { kind: 'signed-in', bootstrap, session } : { kind: 'sign-in', bootstrap });
      } catch (error) {
        if (active && !bootstrapVerified && error instanceof ApiError && error.status === 404) setView({ kind: 'closed' });
        else if (active) setView({ kind: 'unavailable', previewAllowed: !bootstrapVerified && error instanceof ApiError && error.status === null });
      }
    }
    void initialize(slug);
    return () => { active = false; };
  }, [reloadKey]);

  return (
    <main className={`app-layout${view.kind === 'signed-in' ? ' app-layout--workspace' : ''}`}>
      {view.kind !== 'signed-in' && <BrandStory />}
      <section className="login-panel" aria-label="Clinic staff access">
        <div className="panel-top"><span className="panel-top-label">STAFF PORTAL</span><span className="panel-top-rule" /></div>
        <div className="panel-center">
          {clinicContext?.mode === 'demo-path' && <p className="demo-banner" role="status">ClinicPluz demo environment · Use synthetic data only</p>}
          {view.kind === 'sign-in' && <SignInForm bootstrap={view.bootstrap} onSuccess={(bootstrap, session) => setView({ kind: 'signed-in', bootstrap, session })} />}
          {view.kind === 'signed-in' && <SignedInShell bootstrap={view.bootstrap} session={view.session} onSignedOut={() => setReloadKey((count) => count + 1)} onUnverified={() => setView({ kind: 'unavailable', previewAllowed: false })} />}
          {view.kind === 'unavailable' && view.previewAllowed && showDesignPreview && clinicSlug && <SignInForm preview bootstrap={{ clinic: { slug: clinicSlug, displayName: `${clinicSlug[0].toUpperCase()}${clinicSlug.slice(1)} Clinic` }, csrfToken: '' }} onSuccess={(bootstrap, session) => setView({ kind: 'signed-in', bootstrap, session })} />}
          {(view.kind === 'checking' || view.kind === 'invalid-host' || view.kind === 'closed' || (view.kind === 'unavailable' && (!view.previewAllowed || !showDesignPreview))) && <StatusCard kind={view.kind} onRetry={() => setReloadKey((count) => count + 1)} />}
        </div>
        <div className="panel-footer"><span>ClinicPluz</span><span>For authorized clinic staff only</span></div>
      </section>
    </main>
  );
}
