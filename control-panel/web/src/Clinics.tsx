import { useState } from 'react';
import { doorState, featureNames, needsYou, statusText, validWebName, type DoorState } from './model';
import { Confirm, Door, Field, TextField, go, usePanel } from './ui';

const FILTERS: { id: DoorState | ''; name: string }[] = [{ id: '', name: 'All' }, { id: 'open', name: 'Open' }, { id: 'closed', name: 'Closed' }, { id: 'setup', name: 'Needs setup' }, { id: 'leaving', name: 'Leaving' }];

function ConnectDialog({ onClose }: { onClose: () => void }) {
  const { api, overview, reload, say } = usePanel();
  const [slug, setSlug] = useState(''); const [branch, setBranch] = useState('Main'); const [owner, setOwner] = useState('');
  return <Confirm title="Connect an older clinic" action="Connect clinic" ready={validWebName(slug) && !!branch.trim() && !!owner} onClose={onClose}
    work={async () => { await api.connectExisting(slug, owner, branch.trim()); await reload(); say('Clinic connected'); go(`/clinics/${slug}`); }}>
    <p>For a clinic created before owners existed. It keeps its people, records and settings.</p>
    <TextField label="Web name" type="code" value={slug} onChange={(value) => setSlug(value.toLowerCase())} hint="The part after /clinic/ in its sign-in address." />
    <Field label="Owner">{(id) => <select id={id} value={owner} onChange={(event) => setOwner(event.target.value)}><option value="">Choose an owner</option>{overview.customers.map((item) => <option key={item.id} value={item.id}>{item.displayName}</option>)}</select>}</Field>
    <TextField label="Branch name" value={branch} onChange={setBranch} /></Confirm>;
}

export default function Clinics() {
  const { overview } = usePanel();
  const [search, setSearch] = useState(''); const [filter, setFilter] = useState<DoorState | ''>(''); const [connecting, setConnecting] = useState(false);
  const { clinics, deleted } = overview;
  const open = clinics.filter((clinic) => clinic.active).length;
  const waiting = clinics.flatMap((clinic) => { const todo = needsYou(clinic); return todo ? [{ clinic, todo }] : []; });
  const words = search.trim().toLowerCase();
  const shown = clinics.filter((clinic) => (!filter || doorState(clinic) === filter) &&
    (!words || `${clinic.displayName} ${clinic.branchName} ${clinic.customerName} ${clinic.slug}`.toLowerCase().includes(words)));
  if (!clinics.length) return <><section className="street"><div className="street-in"><h1>No clinics yet</h1><p>Add the first one. It takes about two minutes, and its admin gets an email to sign in.</p>
    <button type="button" className="bright" onClick={() => go('/add')}>Add a clinic</button></div></section>
    <main><p className="muted">Is there a clinic from before owners existed? <button type="button" className="link" onClick={() => setConnecting(true)}>Connect it</button></p></main>{connecting && <ConnectDialog onClose={() => setConnecting(false)} />}</>;
  return <>
    <section className="street"><div className="street-in"><h1>{open === clinics.length ? (open === 1 ? 'Your clinic is open' : `All ${open} clinics are open`) : `${open} of ${clinics.length} clinics open`}</h1>
      <ul className="doors" aria-label="All clinics">{clinics.map((clinic) => <li key={clinic.slug}><a href={`#/clinics/${clinic.slug}`} title={`${clinic.displayName}: ${statusText(clinic)}`}>
        <Door state={doorState(clinic)} height={84} /><span>{clinic.displayName}</span><small>{statusText(clinic)}</small></a></li>)}</ul></div></section>
    <main>
      {waiting.length > 0 && <section className="todo"><h2>Waiting for you</h2><ul>{waiting.map(({ clinic, todo }) => <li key={clinic.slug}><a href={`#/clinics/${clinic.slug}`}>{clinic.displayName}</a><span>{todo}</span></li>)}</ul></section>}
      <div className="filters"><label className="grow">Search<input type="search" value={search} placeholder="Clinic, owner or web name" onChange={(event) => setSearch(event.target.value)} /></label>
        <label>Show<select value={filter} onChange={(event) => setFilter(event.target.value as DoorState | '')}>{FILTERS.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label></div>
      {!shown.length ? <p className="empty">No clinic matches.</p> : <table className="clinics"><thead><tr><th>Clinic</th><th>Status</th><th className="wide">Features</th><th className="number">People</th></tr></thead>
        <tbody>{shown.map((clinic) => <tr key={clinic.slug}><td><div className="clinic-cell"><Door state={doorState(clinic)} height={38} /><div><a className="row-link" href={`#/clinics/${clinic.slug}`}>{clinic.displayName}</a><small>{clinic.branchName}, {clinic.customerName}</small></div></div></td>
          <td>{statusText(clinic)}</td><td className="wide">{featureNames(clinic.modules).join(', ') || 'None yet'}</td><td className="number">{clinic.activePeople}</td></tr>)}</tbody></table>}
      <div className="foot-links"><button type="button" className="link" onClick={() => setConnecting(true)}>Connect an older clinic</button>
        {deleted.length > 0 && <details><summary>Deleted clinics ({deleted.length})</summary><ul>{deleted.map((item) => <li key={item.slug}>{item.displayName}, deleted {new Date(item.deletedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}. The web name <code>{item.slug}</code> is not reused.</li>)}</ul></details>}</div>
    </main>{connecting && <ConnectDialog onClose={() => setConnecting(false)} />}</>;
}
