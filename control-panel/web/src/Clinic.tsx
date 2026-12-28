import { useCallback, useEffect, useState } from 'react';
import { ActivityList } from './Activity';
import { InviteDialog, PersonDialog, PersonState } from './People';
import { FEATURES, ROLES, daysLeft, doorState, featureNames, isOn, needsYou, roleName, setFeature, statusText, type ClinicSummary, type FeatureId, type Login, type Person, type Role } from './model';
import { Confirm, Door, Notice, Switch, TextField, day, useAction, usePanel } from './ui';

function PeopleTab({ clinic }: { clinic: ClinicSummary }) {
  const { api, reload } = usePanel();
  const [people, setPeople] = useState<Person[] | null>(null); const [logins, setLogins] = useState<Record<string, Login>>({});
  const [failed, setFailed] = useState(false); const [inviting, setInviting] = useState(false); const [chosen, setSelected] = useState<Person | null>(null);
  const selected = chosen && ((people ?? []).find((item) => item.username === chosen.username) ?? chosen);
  const load = useCallback(async () => {
    setFailed(false);
    try { setPeople(await api.staff(clinic.slug)); } catch { setFailed(true); return; }
    await api.logins(clinic.slug).then((value) => setLogins(value.logins)).catch(() => undefined);
  }, [api, clinic.slug]);
  useEffect(() => { void load(); }, [load]);
  const done = async () => { await Promise.all([load(), reload()]); };
  const sorted = [...people ?? []].sort((a, b) => Number(a.removed) - Number(b.removed) || Number(b.active) - Number(a.active) || a.displayName.localeCompare(b.displayName));
  return <section><div className="section-head"><h2>People</h2>{!clinic.offboarding && <button type="button" className="primary" onClick={() => setInviting(true)}>Invite someone</button>}</div>
    {failed ? <Notice tone="bad">People could not be loaded. <button type="button" className="link" onClick={() => void load()}>Try again</button></Notice> : !people ? <p className="muted">Loading people…</p> :
      !people.length ? <p className="empty">No one yet. Invite a clinic admin first.</p> : <table><thead><tr><th>Name</th><th>Role</th><th className="wide">Email</th><th>Access</th></tr></thead><tbody>{sorted.map((person) =>
        <tr key={person.username} className={person.active ? '' : 'faded'}><td><button type="button" className="row-link" onClick={() => setSelected(person)}>{person.displayName}</button><small>{person.username}</small></td><td>{roleName(person.role)}</td>
          <td className="wide">{logins[person.username]?.email ?? ''}</td><td><PersonState person={person} login={logins[person.username]} /></td></tr>)}</tbody></table>}
    {inviting && <InviteDialog slug={clinic.slug} role={clinic.activeAdmins ? 'doctor' : 'clinic_admin'} onClose={() => setInviting(false)} onDone={done} />}
    {selected && <PersonDialog person={selected} login={logins[selected.username]} onClose={() => setSelected(null)} onDone={done} />}</section>;
}

function FeaturesTab({ clinic }: { clinic: ClinicSummary }) {
  const { api, reload, say } = usePanel(); const { busy, error, run } = useAction();
  const [turningOff, setTurningOff] = useState<FeatureId | null>(null);
  const apply = (id: FeatureId, on: boolean) => async () => { await api.features(clinic.slug, (saved) => setFeature(saved, id, on)); await reload(); say(`${FEATURES.find((item) => item.id === id)!.name} turned ${on ? 'on' : 'off'}`); };
  const off = FEATURES.find((item) => item.id === turningOff);
  const also = off ? FEATURES.filter((item) => item.id !== off.id && isOn(clinic.modules, item.id) && !isOn(setFeature(clinic.modules, off.id, false), item.id)) : [];
  return <section><h2>Features</h2><p className="lead">Changes reach the clinic’s staff on their next click.</p>
    <div className="switches">{FEATURES.map((item) => <Switch key={item.id} label={item.name} detail={item.needs.length ? `${item.does}. Needs ${item.needs.map((id) => FEATURES.find((other) => other.id === id)!.name.toLowerCase()).join(' and ')}.` : `${item.does}.`}
      checked={isOn(clinic.modules, item.id)} disabled={!!busy || !!clinic.offboarding} onChange={(on) => { if (on || !clinic.active) void run(item.id, apply(item.id, on)); else setTurningOff(item.id); }} />)}</div>
    {error && <Notice tone="bad">{error}</Notice>}
    {off && <Confirm title={`Turn off ${off.name.toLowerCase()} at ${clinic.displayName}?`} action={`Turn off ${off.name.toLowerCase()}`} danger onClose={() => setTurningOff(null)} work={apply(off.id, false)}>
      <p>The clinic is open, so staff lose this straight away. Records are kept and come back if you turn it on again.</p>{also.length > 0 && <p>This also turns off {also.map((item) => item.name.toLowerCase()).join(' and ')}, which cannot work without it.</p>}
      {off.id === 'pharmacy' && <p>Reception can still finish a visit by marking that the patient buys medicines outside.</p>}</Confirm>}</section>;
}

function ProfileAccess({ clinic }: { clinic: ClinicSummary }) {
  const { api, say } = usePanel(); const { busy, error, run } = useAction();
  const [saved, setSaved] = useState<{ editRoles: Role[]; version: number } | null>(null);
  const load = useCallback(() => api.profileAccess(clinic.slug).then((value) => setSaved(value.profileAccess)), [api, clinic.slug]);
  useEffect(() => { void load().catch(() => undefined); }, [load]);
  if (!saved) return null;
  return <section><h2>Who can edit the clinic’s profile</h2><p className="lead">The name, address and logo that print on receipts.</p>
    <div className="checks">{ROLES.map((role) => <label key={role.id}><input type="checkbox" disabled={!!busy || !!clinic.offboarding} checked={saved.editRoles.includes(role.id)}
      onChange={(event) => { const editRoles = event.target.checked ? [...saved.editRoles, role.id] : saved.editRoles.filter((item) => item !== role.id);
        void run('profile', async () => { try { await api.setProfileAccess(clinic.slug, saved.version, editRoles); } finally { await load(); } say('Saved'); }); }} />{role.name}</label>)}</div>{error && <Notice tone="bad">{error}</Notice>}</section>;
}

function DetailsTab({ clinic, onLeave }: { clinic: ClinicSummary; onLeave: () => void }) {
  const { api, reload, say, overview } = usePanel(); const { busy, error, run } = useAction();
  const [name, setName] = useState(clinic.displayName); const [branch, setBranch] = useState(clinic.branchName);
  useEffect(() => { setName(clinic.displayName); setBranch(clinic.branchName); }, [clinic.displayName, clinic.branchName]);
  const dirty = name.trim() !== clinic.displayName || branch.trim() !== clinic.branchName;
  return <><section><h2>Name</h2><form className="stack" onSubmit={(event) => { event.preventDefault(); void run('save', async () => { await api.details(clinic, name.trim(), branch.trim()); await reload(); say('Name saved'); }); }}>
    <TextField label="Clinic name" value={name} onChange={setName} /><TextField label="Branch" value={branch} onChange={setBranch} />
    {error && <Notice tone="bad">{error}</Notice>}<button className="primary" disabled={!!busy || !!clinic.offboarding || !dirty || !name.trim() || !branch.trim()}>{busy ? 'Saving…' : 'Save name'}</button></form></section>
    <ProfileAccess clinic={clinic} />
    {!clinic.offboarding && <section><h2>Off-board this clinic</h2><p className="lead">Closes the clinic and starts a {overview.waitDays}-day wait. You can change your mind until then. After that you can delete it for good.</p><button type="button" className="danger" onClick={onLeave}>Off-board clinic</button></section>}</>;
}

const TABS = [['people', 'People'], ['features', 'Features'], ['details', 'Details'], ['activity', 'Activity']] as const;

export default function Clinic({ slug, tab }: { slug: string; tab: string }) {
  const { api, overview, reload, say, clinicOrigin } = usePanel(); const { busy, error, run } = useAction();
  const [asking, setAsking] = useState<'close' | 'leave' | 'delete' | null>(null); const [typed, setTyped] = useState('');
  const clinic = overview.clinics.find((item) => item.slug === slug);
  const deleting = clinic?.offboarding?.status === 'deleting' && !clinic.offboarding.canDelete;
  useEffect(() => { if (!deleting) return; const timer = setInterval(() => void reload().catch(() => undefined), 4000); return () => clearInterval(timer); }, [deleting, reload]);
  if (!clinic) { const gone = overview.deleted.find((item) => item.slug === slug); return <main className="narrow"><h1>{gone ? `${gone.displayName} was deleted` : 'Clinic not found'}</h1><p>{gone ? 'Its records, logins and logo are gone for good.' : `There is no clinic with the web name ${slug}.`}</p><p><a href="#/">Back to clinics</a></p></main>; }
  const state = doorState(clinic); const leaving = clinic.offboarding; const address = `${clinicOrigin}/clinic/${clinic.slug}/login/`;
  const openClinic = () => run('open', async () => {
    const admin = (await api.staff(clinic.slug)).find((person) => person.active && person.role === 'clinic_admin');
    await api.setOpen(clinic, true, admin?.username ?? 'none'); await reload(); say(`${clinic.displayName} is open`);
  });
  const ready = clinic.activeAdmins > 0 && featureNames(clinic.modules).length > 0;
  return <><section className="street clinic-head"><div className="street-in"><Door state={state} height={132} /><div className="who"><a className="back" href="#/">All clinics</a><h1>{clinic.displayName}</h1>
    <p>{clinic.branchName} branch, owned by {clinic.customerName}</p><p className="status">{statusText(clinic)}</p></div>
    {!leaving && <div className="buttons">{clinic.active ? <button type="button" onClick={() => setAsking('close')}>Close clinic</button> : <button type="button" className="bright" disabled={!ready || !!busy} onClick={() => void openClinic()}>{busy ? 'Opening…' : 'Open clinic'}</button>}</div>}</div></section>
    <main>{error && <Notice tone="bad">{error}</Notice>}
      {leaving && (deleting ? <Notice tone="warn"><strong>Deleting now.</strong> This page updates by itself when it is finished.</Notice> :
        <Notice tone={leaving.canDelete ? 'bad' : 'warn'}><p><strong>{leaving.canDelete ? needsYou(clinic) : `This clinic is closed and leaves in ${daysLeft(leaving)} ${daysLeft(leaving) === 1 ? 'day' : 'days'}.`}</strong>{!leaving.canDelete && ` Nothing is deleted yet. From ${day(leaving.deleteAfter)} you can delete it for good.`}</p>
          <div className="buttons">{leaving.status === 'waiting' && <button type="button" disabled={!!busy} onClick={() => void run('keep', async () => { await api.keep(clinic.slug); await reload(); say('Clinic kept. It stays closed until you open it.'); })}>Keep this clinic</button>}
            {leaving.canDelete && <button type="button" className="danger" onClick={() => { setTyped(''); setAsking('delete'); }}>Delete for good</button>}</div></Notice>)}
      {!leaving && !clinic.active && needsYou(clinic) && <Notice tone="warn">{needsYou(clinic)}</Notice>}
      <p className="address">{!clinic.active && !leaving && <strong className="address-closed">Staff cannot sign in until you open this clinic. </strong>}Staff sign in at <a href={address} target="_blank" rel="noreferrer">{address.replace('https://', '')}</a> <button type="button" className="link" onClick={() => void navigator.clipboard.writeText(address).then(() => say('Address copied'), () => say('Could not copy. Select the address instead.'))}>Copy</button></p>
      <nav className="tabs" aria-label="Clinic sections">{TABS.map(([id, label]) => <a key={id} href={`#/clinics/${slug}/${id}`} aria-current={tab === id ? 'page' : undefined}>{label}</a>)}</nav>
      {tab === 'features' ? <FeaturesTab clinic={clinic} /> : tab === 'details' ? <DetailsTab clinic={clinic} onLeave={() => setAsking('leave')} /> : tab === 'activity' ? <section><h2>Activity</h2><ActivityList key={clinic.version} slug={slug} /></section> : <PeopleTab clinic={clinic} />}
    </main>
    {asking === 'close' && <Confirm title={`Close ${clinic.displayName}?`} action="Close clinic" danger onClose={() => setAsking(null)} work={async () => { await api.setOpen(clinic, false, null); await reload(); say(`${clinic.displayName} is closed`); }}>
      <p>Its {clinic.activePeople} {clinic.activePeople === 1 ? 'person stops' : 'people stop'} being able to work in the app on their next click, even in the middle of a visit. Nothing is deleted, and you can open it again any time.</p></Confirm>}
    {asking === 'leave' && <Confirm title={`Off-board ${clinic.displayName}?`} action="Off-board clinic" danger onClose={() => setAsking(null)} work={async () => { await api.startLeaving(clinic); await reload(); say('Off-boarding started'); }}>
      <p>The clinic closes now and its staff lose access.</p><p>For {overview.waitDays} days nothing is deleted and you can keep the clinic with one click. After that, you can delete it for good. It never deletes itself.</p></Confirm>}
    {asking === 'delete' && <Confirm title={`Delete ${clinic.displayName} for good?`} action="Delete for good" danger ready={typed === clinic.slug} onClose={() => setAsking(null)} work={async () => { await api.deleteForGood(clinic.slug, typed); await reload(); }}>
      <p>This deletes every patient, visit, prescription, bill, login and logo of this clinic. <strong>It cannot be undone.</strong></p><p>Make sure the clinic already has its own copy of any records it must keep.</p>
      <TextField label={`Type ${clinic.slug} to confirm`} type="code" value={typed} onChange={setTyped} /></Confirm>}</>;
}
