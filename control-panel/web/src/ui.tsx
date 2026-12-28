import { createContext, useContext, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Problem, type Api } from './api';
import { problemText, type DoorState, type Overview } from './model';

export interface Panel { api: Api; overview: Overview; reload: () => Promise<void>; say: (message: string) => void; clinicOrigin: string }
export const PanelContext = createContext<Panel | null>(null);
export function usePanel(): Panel { const value = useContext(PanelContext); if (!value) throw new Error('Missing panel'); return value; }
export const go = (path: string): void => { window.location.hash = path; };

export function Logo({ size = 32 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 512 512" aria-hidden="true">
    <rect width="512" height="512" rx="110" fill="#0b2b2a" /><path d="M140 384V234a116 116 0 0 1 232 0V384Z" fill="#fff" />
    <path d="M172 384V234a84 84 0 0 1 168 0V384Z" fill="#5fe0c4" /><path d="M204 384V234a52 52 0 0 1 104 0V384Z" fill="#0e8c7a" />
    <rect x="246" y="257" width="20" height="62" rx="5" fill="#fff" /><rect x="225" y="278" width="62" height="20" rx="5" fill="#fff" /></svg>;
}
/** A clinic is a doorway: lit when open, shut when closed, an outline until it is set up, amber when it is leaving. */
export function Door({ state, height = 44 }: { state: DoorState; height?: number }) {
  return <svg className={`door door-${state}`} height={height} width={height * 0.7} viewBox="0 0 56 80" aria-hidden="true">
    <path className="door-frame" d="M3 79V28a25 25 0 0 1 50 0V79Z" />
    <path className="door-inside" d="M10 79V28a18 18 0 0 1 36 0V79Z" />
    {state === 'open' ? <path className="door-leaf" d="M10 79V28A18 18 0 0 1 20 11.9V79Z" /> : state !== 'setup' && <circle className="door-knob" cx="39" cy="48" r="2.6" />}
  </svg>;
}
export function Notice({ tone = 'info', children }: { tone?: 'info' | 'warn' | 'bad'; children: ReactNode }) {
  return <div className={`notice notice-${tone}`} role={tone === 'bad' ? 'alert' : undefined}>{children}</div>;
}
/** Runs one change at a time, shows what went wrong in plain words, and refreshes stale data after a conflict. */
export function useAction(refresh?: () => Promise<void>) {
  const { reload } = usePanel();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const running = useRef(false);
  async function run(name: string, work: () => Promise<void>): Promise<boolean> {
    if (running.current) return false;
    running.current = true; setBusy(name); setError('');
    try { await work(); return true; } catch (problem) {
      const code = problem instanceof Problem ? problem.code : 'server';
      if (code !== 'expired') setError(problemText(code));
      if (['version_conflict', 'offboarding', 'not_offboarding'].includes(code)) await (refresh ?? reload)().catch(() => undefined);
      return false;
    } finally { running.current = false; setBusy(null); }
  }
  return { busy, error, run, clear: () => setError('') };
}
export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null); const id = useId();
  useEffect(() => { const node = ref.current; if (node && !node.open) node.showModal(); }, []);
  return <dialog ref={ref} aria-labelledby={id} onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <header><h2 id={id}>{title}</h2><button type="button" className="close" aria-label="Close" onClick={onClose}>×</button></header>
    {children}
  </dialog>;
}
export function Field({ label, hint, error, children }: { label: string; hint?: ReactNode; error?: string; children: (id: string, describedBy: string | undefined) => ReactNode }) {
  const id = useId();
  return <div className={error ? 'field field-bad' : 'field'}><label htmlFor={id}>{label}</label>{children(id, hint || error ? `${id}-hint` : undefined)}
    {(error || hint) && <p id={`${id}-hint`}>{error || hint}</p>}</div>;
}
export function TextField({ label, value, onChange, hint, error, type = 'text', prefix }: { label: string; value: string; onChange: (value: string) => void; hint?: ReactNode; error?: string; type?: string; prefix?: string }) {
  const code = type === 'code';
  return <Field label={label} hint={hint} error={error}>{(id, described) => <span className="input">{prefix && <span className="prefix">{prefix}</span>}
    <input id={id} aria-describedby={described} aria-invalid={error ? true : undefined} type={code ? 'text' : type} value={value} maxLength={type === 'email' ? 254 : 120} autoComplete="off"
      {...(code ? { autoCapitalize: 'none', spellCheck: false } : {})} onChange={(event) => onChange(event.target.value)} /></span>}</Field>;
}
export function Switch({ label, detail, checked, disabled, onChange }: { label: string; detail: string; checked: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  return <label className="switch"><input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
    <span className="track" aria-hidden="true" /><span><strong>{label}</strong><small>{detail}</small></span></label>;
}
export function Confirm({ title, action, danger, children, onClose, work, ready = true, refresh }: { title: string; action: string; danger?: boolean; children: ReactNode; onClose: () => void; work: () => Promise<void>; ready?: boolean; refresh?: () => Promise<void> }) {
  const { busy, error, run } = useAction(refresh);
  async function submit(event: FormEvent) { event.preventDefault(); if (ready && await run('go', work)) onClose(); }
  return <Dialog title={title} onClose={onClose}><form onSubmit={submit}>{children}{error && <Notice tone="bad">{error}</Notice>}
    <footer><button type="button" className="quiet" onClick={onClose}>Cancel</button>
      <button className={danger ? 'danger' : 'primary'} disabled={!!busy || !ready}>{busy ? 'Working…' : action}</button></footer></form></Dialog>;
}
export const when = (iso: string): string => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
export const day = (iso: string): string => new Date(iso).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' });
