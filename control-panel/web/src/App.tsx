import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Activity from './Activity';
import AddClinic from './AddClinic';
import Clinic from './Clinic';
import Clinics from './Clinics';
import Owners from './Owners';
import People from './People';
import { Problem, createApi } from './api';
import { problemText, type Overview } from './model';
import { completeSignIn, configFromEnv, managedSignOut, shouldResume, startSignIn, type AccessSession } from './oauth';
import { Door, Logo, Notice, PanelContext, go } from './ui';

const config = configFromEnv(import.meta.env as unknown as Record<string, string | undefined>, window.location);
const clinicOrigin = (import.meta.env.VITE_CLINIC_APP_ORIGIN as string | undefined) ?? '';
const route = () => window.location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
// React runs effects twice in development; the one-time sign-in code must be used once.
let signingIn: Promise<AccessSession | null> | null = null;

function SignIn({ error, busy, ended }: { error: string; busy: boolean; ended?: boolean }) {
  const [going, setGoing] = useState(false);
  return <div className="gate"><div className="gate-doors" aria-hidden="true"><Door state="closed" height={150} /><Door state="open" height={210} /><Door state="closed" height={150} /></div>
    <Logo size={44} /><h1>{ended ? 'Your session ended' : 'ClinicPluz control panel'}</h1><p>{ended ? 'Sign in again to carry on where you were.' : 'For the ClinicPluz team. Clinic staff sign in at their own clinic’s address.'}</p>
    {error && <Notice tone="bad">{error}</Notice>}{!config ? <Notice tone="bad">Sign-in is not set up in this build.</Notice> :
      <button type="button" className="bright" disabled={busy || going} onClick={() => { setGoing(true); void startSignIn(config).catch(() => setGoing(false)); }}>{busy || going ? 'Signing in…' : 'Sign in'}</button>}</div>;
}

export default function App() {
  const [session, setSession] = useState<AccessSession | null>(null); const [starting, setStarting] = useState(true); const [ended, setEnded] = useState(false);
  const [signInError, setSignInError] = useState(''); const [overview, setOverview] = useState<Overview | null>(null); const [loadError, setLoadError] = useState('');
  const [path, setPath] = useState(route); const [message, setMessage] = useState(''); const timer = useRef(0);
  const current = useRef<AccessSession | null>(null); current.current = session;
  useEffect(() => {
    if (!config) { setStarting(false); return; }
    signingIn ??= completeSignIn(config).then((value) => { if (!value && shouldResume()) return startSignIn(config).then(() => new Promise<null>(() => undefined)); return value; });
    signingIn.then((value) => { setSession(value); setPath(route()); }, (problem: Error) => setSignInError(problem.message)).finally(() => setStarting(false));
  }, []);
  useEffect(() => { const change = () => { setPath(route()); window.scrollTo(0, 0); }; window.addEventListener('hashchange', change); return () => window.removeEventListener('hashchange', change); }, []);
  const api = useMemo(() => createApi(() => { const value = current.current; return value && value.expiresAt > Date.now() + 5000 ? value.accessToken : null; }, () => setEnded(true)), []);
  const load = useCallback(async () => { setOverview(await api.overview()); }, [api]);
  const first = useCallback(async () => { setLoadError(''); try { await load(); } catch (problem) { setLoadError(problemText(problem instanceof Problem ? problem.code : 'server')); } }, [load]);
  useEffect(() => { if (session) void first(); }, [session, first]);
  const say = useCallback((text: string) => { setMessage(text); window.clearTimeout(timer.current); timer.current = window.setTimeout(() => setMessage(''), 7000); }, []);
  // The change itself is already saved when this runs, so a failed refresh must not look like a failed change.
  const reload = useCallback(() => load().catch(() => say('Saved, but this page could not refresh. Reload it to see the latest.')), [load, say]);
  const panel = useMemo(() => overview && { api, overview, reload, say, clinicOrigin }, [api, overview, reload, say]);
  const [page = '', slug = '', tab = 'people'] = path;
  useEffect(() => { document.title = `${page === 'clinics' ? overview?.clinics.find((item) => item.slug === slug)?.displayName ?? 'Clinic' : page === 'add' ? 'Add a clinic' : page ? page[0].toUpperCase() + page.slice(1) : 'Clinics'} | ClinicPluz control panel`; }, [page, slug, overview]);
  if (!session || ended) return <SignIn error={signInError} busy={starting} ended={ended} />;
  const nav = [['', 'Clinics'], ['people', 'People'], ['owners', 'Owners'], ['activity', 'Activity']];
  return <><header className="top"><a className="brand" href="#/"><Logo />ClinicPluz<span>Control panel</span></a>
    <nav aria-label="Main">{nav.map(([id, label]) => <a key={id} href={`#/${id}`} aria-current={page === id || (!id && page === 'clinics') ? 'page' : undefined}>{label}</a>)}</nav>
    <div className="top-end"><button type="button" className="bright" onClick={() => go('/add')}>Add a clinic</button><button type="button" className="ghost" onClick={() => config && managedSignOut(config)}>Sign out</button></div></header>
    {loadError ? <main><Notice tone="bad">{loadError} <button type="button" className="link" onClick={() => void first()}>Try again</button></Notice></main> : !panel ? <main><p className="muted">Loading clinics…</p></main> :
      <PanelContext.Provider value={panel}>{page === 'people' ? <People /> : page === 'owners' ? <Owners /> : page === 'activity' ? <Activity /> : page === 'add' ? <AddClinic /> :
        page === 'clinics' && slug ? <Clinic key={slug} slug={slug} tab={tab} /> : <Clinics />}</PanelContext.Provider>}
    <div className="toast" role="status">{message && <p>{message}</p>}</div></>;
}
