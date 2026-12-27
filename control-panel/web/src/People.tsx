import { useEffect, useState, type FormEvent } from 'react';
import { ROLES, roleName, suggestUsername, validEmail, validUsername, type Login, type Person, type Role } from './model';
import { Confirm, Dialog, Field, Notice, TextField, go, useAction, usePanel, when } from './ui';

function RoleSelect({ value, onChange, disabled }: { value: Role; onChange: (role: Role) => void; disabled?: boolean }) {
  // Older roles stay visible on people who already have them, but are not offered to anyone new.
  const options = ROLES.some((role) => role.id === value) ? ROLES : [...ROLES, { id: value, name: roleName(value), does: '' }];
  return <Field label="Role" hint={options.find((role) => role.id === value)?.does}>{(id, described) =>
    <select id={id} aria-describedby={described} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value as Role)}>
      {options.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}</select>}</Field>;
}

export function InviteDialog({ slug, role: first = 'doctor', onClose, onDone }: { slug: string; role?: Role; onClose: () => void; onDone: () => Promise<void> }) {
  const { api, overview, say } = usePanel();
  const { busy, error, run } = useAction();
  const [name, setName] = useState(''); const [email, setEmail] = useState(''); const [role, setRole] = useState<Role>(first);
  const [typed, setTyped] = useState<string | null>(null); const [checked, setChecked] = useState(false);
  const username = typed ?? suggestUsername(name);
  const bad = { name: !name.trim() ? 'Enter the person’s name.' : '', email: !validEmail(email) ? 'Enter a full email address.' : '',
    username: !validUsername(username) ? 'Use at least 3 small letters, numbers, dots or dashes.' : '' };
  async function submit(event: FormEvent) {
    event.preventDefault(); setChecked(true);
    if (bad.name || bad.email || bad.username) return;
    if (await run('invite', () => api.invite(slug, { username, email: email.trim(), displayName: name.trim(), role }).then(() => undefined))) {
      say(`Invite sent to ${email.trim()}`); onClose(); await onDone();
    }
  }
  return <Dialog title={`Invite someone to ${overview.clinics.find((item) => item.slug === slug)?.displayName ?? slug}`} onClose={onClose}><form onSubmit={submit} noValidate>
    <TextField label="Full name" value={name} onChange={setName} error={checked ? bad.name : ''} hint="For a doctor, write it as it should print, such as Dr Ravi Kumar." />
    <RoleSelect value={role} onChange={setRole} />
    <TextField label="Email" type="email" value={email} onChange={setEmail} error={checked ? bad.email : ''} hint="A temporary password goes here. They choose their own at first sign-in." />
    <TextField label="Username" type="code" value={username} onChange={(value) => setTyped(value.toLowerCase())} error={checked ? bad.username : ''} hint="What they type to sign in. It cannot be changed later." />
    {error && <Notice tone="bad">{error}</Notice>}
    <footer><button type="button" className="quiet" onClick={onClose}>Cancel</button><button className="primary" disabled={!!busy}>{busy ? 'Sending…' : 'Send invite'}</button></footer>
  </form></Dialog>;
}

const LOGIN_TEXT: Record<Login['status'], string> = { invited: 'Invited, has not signed in yet', ready: 'Signs in with their own password',
  disabled: 'Login is blocked in AWS', needs_reset: 'Has to reset their password', missing: 'Login is missing in AWS' };

export function PersonDialog({ person, login: known, onClose, onDone }: { person: Person; login?: Login; onClose: () => void; onDone: () => Promise<void> }) {
  const { api, overview, say } = usePanel();
  const { busy, error, run } = useAction(onDone);
  const [name, setName] = useState(person.displayName); const [role, setRole] = useState(person.role);
  const [login, setLogin] = useState<Login | null>(known ?? null); const [email, setEmail] = useState<string | null>(null);
  const [asking, setAsking] = useState<'remove' | 'reset' | null>(null);
  const clinic = overview.clinics.find((item) => item.slug === person.clinicSlug);
  const locked = !!clinic?.offboarding;
  useEffect(() => { if (!known) void api.logins(person.clinicSlug).then(({ logins }) => setLogin(logins[person.username] ?? null)).catch(() => undefined); }, [api, known, person.clinicSlug, person.username]);
  useEffect(() => { if (known) setLogin(known); }, [known]);
  const change = async (label: string, message: string, work: () => Promise<unknown>) => {
    // Refresh first: the next click on this person must already have the latest version.
    if (await run(label, async () => { await work(); await onDone(); })) { say(message); onClose(); }
  };
  const dirty = name.trim() !== person.displayName || role !== person.role;
  if (asking === 'remove') return <Confirm title={`Remove ${person.displayName}?`} action="Remove person" danger refresh={onDone} onClose={() => setAsking(null)}
    work={async () => { await api.remove(person); await onDone(); say(`${person.displayName} removed`); onClose(); }}>
    <p>They lose access immediately and their login is deleted. This cannot be undone.</p>
    <p>Visits and bills they worked on stay in the clinic. The username <code>{person.username}</code> is never given to anyone else.</p>
    <p>If they may come back, turn their access off instead.</p></Confirm>;
  if (asking === 'reset') return <Confirm title={`Reset the password of ${person.displayName}?`} action="Reset password" onClose={() => setAsking(null)}
    work={async () => { const { sent } = await api.resetPassword(person); await onDone(); say(sent ? `New temporary password sent to ${login?.email ?? person.displayName}` : 'Password reset, but the email was not sent. Use "Send invite again".'); onClose(); }}>
    <p>Their current password stops working. A temporary one goes to <strong>{login?.email ?? 'their email'}</strong>, and they choose a new one when they sign in.</p></Confirm>;
  return <Dialog title={person.displayName} onClose={onClose}>
    <dl className="facts"><div><dt>Clinic</dt><dd><a href={`#/clinics/${person.clinicSlug}`} onClick={onClose}>{clinic?.displayName ?? person.clinicSlug}</a></dd></div>
      <div><dt>Username</dt><dd><code>{person.username}</code></dd></div>
      <div><dt>Email</dt><dd>{login ? login.email ?? 'Not known' : 'Loading…'}</dd></div>
      <div><dt>Login</dt><dd>{!login ? 'Loading…' : LOGIN_TEXT[login.status]}{login?.status === 'invited' && login.since ? ` (sent ${when(login.since)})` : ''}</dd></div></dl>
    {person.removed ? <Notice>This person was removed. Their name stays on past visits and bills.</Notice> : locked ? <Notice tone="warn">This clinic is being off-boarded, so people cannot be changed.</Notice> : <>
      {!person.active && <Notice tone="warn">Access is off. They cannot use the clinic app.</Notice>}
      <form onSubmit={(event) => { event.preventDefault(); if (dirty && name.trim()) void change('save', 'Changes saved', () => api.update(person, { displayName: name.trim(), role })); }}>
        <TextField label="Full name" value={name} onChange={setName} /><RoleSelect value={role} onChange={setRole} />
        <button className="primary" disabled={!!busy || !dirty || !name.trim()}>{busy === 'save' ? 'Saving…' : 'Save changes'}</button></form>
      {error && <Notice tone="bad">{error}</Notice>}
      {email !== null && <form className="inline-form" onSubmit={(event) => { event.preventDefault(); if (validEmail(email)) void change('email', 'Email changed', () => api.changeEmail(person, email.trim())); }}>
        <TextField label="New email" type="email" value={email} onChange={setEmail} hint={login?.status === 'invited' ? 'The invite is sent again to this address.' : 'Used for password resets.'} />
        <button className="primary" disabled={!!busy || !validEmail(email)}>{busy === 'email' ? 'Changing…' : 'Change email'}</button></form>}
      <div className="person-actions">
        {person.active && login?.status === 'invited' && <button type="button" disabled={!!busy} onClick={() => void change('resend', 'Invite sent again', () => api.resendInvite(person))}>Send invite again</button>}
        {person.active && login && ['ready', 'needs_reset'].includes(login.status) && <button type="button" disabled={!!busy} onClick={() => setAsking('reset')}>Reset password</button>}
        {person.active && email === null && login?.status !== 'missing' && <button type="button" disabled={!!busy} onClick={() => setEmail(login?.email ?? '')}>Change email</button>}
        <button type="button" disabled={!!busy} onClick={() => void change('access', person.active ? 'Access turned off' : 'Access turned on', () => api.update(person, { active: !person.active }))}>{person.active ? 'Turn access off' : 'Turn access on'}</button>
        <button type="button" className="danger-text" disabled={!!busy} onClick={() => setAsking('remove')}>Remove for good</button>
      </div></>}
  </Dialog>;
}

export function PersonState({ person, login }: { person: Person; login?: Login }) {
  if (person.removed) return <span className="muted">Removed</span>;
  if (!person.active) return <span className="state-off">Access off</span>;
  if (login?.status === 'invited') return <span className="state-wait">Invited</span>;
  if (login?.status === 'missing' || login?.status === 'disabled') return <span className="state-wait">Login problem</span>;
  return <span>Active</span>;
}

export default function People() {
  const { api, overview, reload } = usePanel();
  const [people, setPeople] = useState<Person[] | null>(null); const [failed, setFailed] = useState(false);
  const [search, setSearch] = useState(''); const [role, setRole] = useState(''); const [access, setAccess] = useState('on');
  const [chosen, setSelected] = useState<Person | null>(null);
  const selected = chosen && ((people ?? []).find((item) => item.clinicSlug === chosen.clinicSlug && item.username === chosen.username) ?? chosen);
  const load = async () => { setFailed(false); try { setPeople(await api.people()); } catch { setFailed(true); } };
  useEffect(() => { void load(); }, []);
  const clinicName = (slug: string) => overview.clinics.find((item) => item.slug === slug)?.displayName ?? slug;
  const words = search.trim().toLowerCase();
  const shown = (people ?? []).filter((person) => (!role || person.role === role) &&
    (access === 'on' ? person.active : access === 'off' ? !person.active && !person.removed : person.removed) &&
    (!words || `${person.displayName} ${person.username} ${clinicName(person.clinicSlug)}`.toLowerCase().includes(words)))
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
  return <main><div className="page-head"><div><h1>People</h1><p>Everyone who can sign in to a clinic.</p></div></div>
    <div className="filters"><label className="grow">Search<input type="search" value={search} placeholder="Name, username or clinic" onChange={(event) => setSearch(event.target.value)} /></label>
      <label>Role<select value={role} onChange={(event) => setRole(event.target.value)}><option value="">All roles</option>{ROLES.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <label>Access<select value={access} onChange={(event) => setAccess(event.target.value)}><option value="on">Has access</option><option value="off">Access off</option><option value="removed">Removed</option></select></label></div>
    {failed ? <Notice tone="bad">People could not be loaded. <button type="button" className="link" onClick={() => void load()}>Try again</button></Notice> :
      !people ? <p className="muted">Loading people…</p> : !shown.length ? <p className="empty">{people.length ? 'No one matches these filters.' : 'No one has been invited yet. Add a clinic to invite its first admin.'}</p> :
        <><p className="count" role="status">{shown.length} {shown.length === 1 ? 'person' : 'people'}</p>
          <table><thead><tr><th>Name</th><th>Role</th><th>Clinic</th><th className="wide">Username</th></tr></thead><tbody>{shown.map((person) =>
            <tr key={`${person.clinicSlug}/${person.username}`}><td><button type="button" className="row-link" onClick={() => setSelected(person)}>{person.displayName}</button></td>
              <td>{roleName(person.role)}</td><td><button type="button" className="link plain" onClick={() => go(`/clinics/${person.clinicSlug}`)}>{clinicName(person.clinicSlug)}</button></td><td className="wide"><code>{person.username}</code></td></tr>)}</tbody></table></>}
    {selected && <PersonDialog person={selected} onClose={() => setSelected(null)} onDone={async () => { await Promise.all([load(), reload()]); }} />}
  </main>;
}
