import { useState } from 'react';
import type { Owner } from './model';
import { Confirm, TextField, usePanel } from './ui';

export default function Owners() {
  const { api, overview, reload, say } = usePanel();
  const [editing, setEditing] = useState<Owner | null>(null); const [removing, setRemoving] = useState<Owner | null>(null); const [name, setName] = useState('');
  return <main className="narrow"><div className="page-head"><div><h1>Owners</h1><p>The people or companies your clinics belong to.</p></div></div>
    {!overview.customers.length ? <p className="empty">An owner is added together with their first clinic.</p> :
      <ul className="owners">{overview.customers.map((owner) => { const clinics = overview.clinics.filter((item) => item.customerId === owner.id); return <li key={owner.id}>
        <div><h2>{owner.displayName}</h2><p>{clinics.length ? clinics.map((item, index) => <span key={item.slug}>{index > 0 && ', '}<a href={`#/clinics/${item.slug}`}>{item.displayName}</a></span>) : 'No clinics'}</p></div>
        <div className="buttons"><button type="button" onClick={() => { setName(owner.displayName); setEditing(owner); }}>Rename</button>{!clinics.length && <button type="button" className="danger-text" onClick={() => setRemoving(owner)}>Remove</button>}</div></li>; })}</ul>}
    {editing && <Confirm title={`Rename ${editing.displayName}`} action="Save name" ready={!!name.trim() && name.trim() !== editing.displayName} onClose={() => setEditing(null)}
      work={async () => { await api.renameOwner(editing, name.trim()); say('Name saved'); await reload(); }}><TextField label="Owner’s name" value={name} onChange={setName} /></Confirm>}
    {removing && <Confirm title={`Remove ${removing.displayName}?`} action="Remove owner" danger onClose={() => setRemoving(null)}
      work={async () => { await api.removeOwner(removing); say('Owner removed'); await reload(); }}><p>They have no clinics, so nothing else is affected.</p></Confirm>}
  </main>;
}
