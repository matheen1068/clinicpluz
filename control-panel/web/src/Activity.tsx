import { useCallback, useEffect, useState } from 'react';
import { activityText, namesClinic, type Activity as Item } from './model';
import { Notice, day, usePanel } from './ui';

export function ActivityList({ slug }: { slug: string | null }) {
  const { api, overview } = usePanel();
  const [items, setItems] = useState<Item[] | null>(null); const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false); const [failed, setFailed] = useState(false);
  const load = useCallback(async (after: string | null) => {
    setBusy(true); setFailed(false);
    try { const page = await api.activity(slug, after); setItems((old) => after ? [...old ?? [], ...page.items] : page.items); setCursor(page.nextCursor); }
    catch { setFailed(true); } finally { setBusy(false); }
  }, [api, slug]);
  useEffect(() => { void load(null); }, [load]);
  const nameOf = (clinicSlug: string) => overview.clinics.find((entry) => entry.slug === clinicSlug)?.displayName ??
    overview.deleted.find((entry) => entry.slug === clinicSlug)?.displayName ?? clinicSlug;
  const link = (clinicSlug: string) => overview.clinics.some((entry) => entry.slug === clinicSlug)
    ? <a href={`#/clinics/${clinicSlug}`}>{nameOf(clinicSlug)}</a> : nameOf(clinicSlug);
  let lastDay = '';
  return <>{items?.length === 0 && <p className="empty">Nothing has been changed yet.</p>}
    <ol className="activity">{items?.map((item) => { const today = day(item.at); const heading = today !== lastDay; lastDay = today;
      const system = item.action === 'clinic.deleted' || item.action === 'deletion.failed';
      return <li key={item.id}>{heading && <h3>{today}</h3>}<div><time dateTime={item.at}>{new Date(item.at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}</time>
        <p><strong>{system ? 'ClinicPluz' : item.byYou ? 'You' : 'Another operator'}</strong> {slug || !item.clinicSlug ? activityText(item) : namesClinic(item.action) ? activityText(item, nameOf(item.clinicSlug)) : <>{activityText(item)} at {link(item.clinicSlug)}</>}</p></div></li>; })}</ol>
    {failed && <Notice tone="bad">Activity could not be loaded. <button type="button" className="link" onClick={() => void load(cursor)}>Try again</button></Notice>}
    {!items && !failed && <p className="muted">Loading activity…</p>}
    {cursor && <button type="button" disabled={busy} onClick={() => void load(cursor)}>{busy ? 'Loading…' : 'Show older'}</button>}</>;
}
export default function Activity() {
  return <main className="narrow"><div className="page-head"><div><h1>Activity</h1><p>Every change made from this panel. Older entries, from before this version, are on each clinic’s own page.</p></div></div><ActivityList slug={null} /></main>;
}
