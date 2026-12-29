import { useState, type FormEvent } from 'react';
import { FEATURES, isOn, noModules, problemText, setFeature, suggestUsername, validEmail, validUsername, validWebName, webName, type FeatureId } from './model';
import { Door, Field, Notice, Switch, TextField, go, useAction, usePanel } from './ui';

export default function AddClinic() {
  const { api, overview, reload, say, clinicOrigin } = usePanel();
  const { busy, error, run } = useAction();
  const [ownerId, setOwnerId] = useState(''); const [ownerName, setOwnerName] = useState('');
  const [name, setName] = useState(''); const [branch, setBranch] = useState('Main'); const [typedSlug, setSlug] = useState<string | null>(null);
  const [modules, setModules] = useState(() => (['desk', 'visits', 'billing'] as FeatureId[]).reduce((saved, id) => setFeature(saved, id, true), noModules()));
  const [admin, setAdmin] = useState(''); const [email, setEmail] = useState(''); const [typedUser, setUser] = useState<string | null>(null);
  const [open, setOpen] = useState(true); const [checked, setChecked] = useState(false);
  const slug = typedSlug ?? webName(branch.trim().toLowerCase() === 'main' ? name : `${name} ${branch}`); const username = typedUser ?? suggestUsername(admin);
  const taken = overview.clinics.some((item) => item.slug === slug) || overview.deleted.some((item) => item.slug === slug);
  const twin = overview.clinics.some((item) => item.customerId === ownerId && item.branchName.trim().toLowerCase() === branch.trim().toLowerCase());
  const bad = { owner: !ownerId && !ownerName.trim() ? 'Enter the owner’s name.' : '', name: !name.trim() ? 'Enter the clinic’s name.' : '',
    branch: !branch.trim() ? 'Enter a branch name.' : twin ? 'This owner already has a branch with that name.' : '',
    slug: !validWebName(slug) ? 'Use small letters, numbers and dashes.' : taken ? 'Already used, or belonged to a deleted clinic. Choose another.' : '',
    admin: !admin.trim() ? 'Enter the admin’s name.' : '', email: !validEmail(email) ? 'Enter a full email address.' : '',
    username: !validUsername(username) ? 'Use at least 3 small letters, numbers, dots or dashes.' : '' };
  const show = (key: keyof typeof bad) => checked ? bad[key] : key === 'slug' && taken || key === 'branch' && twin ? bad[key] : '';
  async function submit(event: FormEvent) {
    event.preventDefault(); setChecked(true);
    if (Object.values(bad).some(Boolean)) { requestAnimationFrame(() => document.querySelector<HTMLElement>('[aria-invalid]')?.focus()); return; }
    await run('add', async () => {
      const made = await api.onboard({ owner: ownerId ? { id: ownerId } : { displayName: ownerName.trim() }, slug, displayName: name.trim(), branchName: branch.trim(), modules,
        admin: { displayName: admin.trim(), username, email: email.trim() }, open });
      await reload();
      say(made.inviteProblem ? `Clinic added, but the admin was not invited. ${problemText(made.inviteProblem)}` : made.open ? `${name.trim()} is open. Invite sent to ${email.trim()}` : `Clinic added. Invite sent to ${email.trim()}`);
      go(`/clinics/${made.slug}`);
    });
  }
  return <main><div className="page-head"><div><h1>Add a clinic</h1><p>Creates the clinic and emails its admin a login.</p></div></div>
    <form className="add" onSubmit={submit} noValidate><div className="add-form">
      <fieldset><legend>The clinic</legend>
        {overview.customers.length > 0 && <Field label="Owner">{(id) => <select id={id} value={ownerId} onChange={(event) => setOwnerId(event.target.value)}><option value="">New owner</option>{overview.customers.map((item) => <option key={item.id} value={item.id}>{item.displayName}</option>)}</select>}</Field>}
        {!ownerId && <TextField label={overview.customers.length ? 'New owner’s name' : 'Owner’s name'} value={ownerName} onChange={setOwnerName} error={show('owner')} hint="The person or company the clinic belongs to." />}
        <TextField label="Clinic name" value={name} onChange={setName} error={show('name')} hint="Staff see this when they sign in." />
        <div className="pair"><TextField label="Branch" value={branch} onChange={setBranch} error={show('branch')} hint="Keep “Main” if there is only one." />
          <TextField label="Web name" type="code" value={slug} onChange={(value) => setSlug(value.toLowerCase())} error={show('slug')} hint="Part of its sign-in address. Cannot be changed later." /></div></fieldset>
      <fieldset><legend>Features</legend>{FEATURES.map((item) => <Switch key={item.id} label={item.name} detail={item.does} checked={isOn(modules, item.id)} onChange={(on) => setModules(setFeature(modules, item.id, on))} />)}</fieldset>
      <fieldset><legend>Its admin</legend><TextField label="Full name" value={admin} onChange={setAdmin} error={show('admin')} />
        <div className="pair"><TextField label="Email" type="email" value={email} onChange={setEmail} error={show('email')} hint="They get a link here to choose their password." />
          <TextField label="Username" type="code" value={username} onChange={(value) => setUser(value.toLowerCase())} error={show('username')} hint="What they type to sign in." /></div></fieldset>
      <Switch label="Open the clinic now" detail="Turn off to finish preparing first and open it later." checked={open} onChange={setOpen} />
      {error && <Notice tone="bad">{error}</Notice>}
      <div className="buttons"><button className="primary" disabled={!!busy}>{busy ? 'Adding…' : open ? 'Add and open clinic' : 'Add clinic'}</button><a href="#/">Cancel</a></div></div>
      <aside className="preview" aria-hidden="true"><Door state={open && name.trim() ? 'open' : name.trim() ? 'closed' : 'setup'} height={190} /><strong>{name.trim() || 'New clinic'}</strong><span>{clinicOrigin.replace('https://', '')}/clinic/{slug || '…'}</span></aside>
    </form></main>;
}
