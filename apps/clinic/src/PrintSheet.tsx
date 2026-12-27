import { useState, type ReactNode } from 'react';

export interface Letterhead { displayName: string; address?: string | null; phone?: string | null; email?: string | null; logoUrl?: string | null }

const IST = 'Asia/Kolkata';
export function printDate(value: string): string {
  return new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric' }).format(new Date(`${value}T00:00:00Z`));
}
export function printDay(value: string): string {
  return new Intl.DateTimeFormat('en-IN', { timeZone: IST, day: '2-digit', month: 'short', year: 'numeric' }).format(new Date(value));
}
export function printTime(value: string): string {
  return new Intl.DateTimeFormat('en-IN', { timeZone: IST, day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(value));
}

/** Prints once every logo on the sheet has loaded (or failed), with a useful file name instead of the page title. */
export async function printDocument(title: string): Promise<void> {
  const images = [...document.querySelectorAll<HTMLImageElement>('.print-sheet img')];
  await Promise.race([
    Promise.all(images.map((image) => image.decode().catch(() => undefined))),
    new Promise((resolve) => window.setTimeout(resolve, 4000)),
  ]);
  const previous = document.title;
  const restore = () => { document.title = previous; window.removeEventListener('afterprint', restore); };
  window.addEventListener('afterprint', restore);
  document.title = title;
  try { window.print(); } catch (error) { restore(); throw error; }
}

/** A labelled blank to complete by pen: shown where ClinicPluz does not hold the detail yet. */
export function Blank({ label, wide = false }: { label: string; wide?: boolean }) {
  return <p className={`sheet-blank${wide ? ' is-wide' : ''}`}><strong>{label}</strong><span /></p>;
}

export interface PrintedDoctor { displayName: string; qualifications?: string; specialization?: string; registrationNumber?: string; registrationCouncil?: string }
/** Name, degrees and registration, as entered by the clinic admin. A missing number prints as a blank to fill in. */
export function DoctorCredentials({ doctor }: { doctor: PrintedDoctor }) {
  return <div className="sheet-doctor"><p className="sheet-doctor-name">{doctor.displayName}</p>
    {doctor.qualifications?.trim() && <p>{doctor.qualifications}</p>}
    {doctor.specialization?.trim() && <p>{doctor.specialization}</p>}
    {doctor.registrationNumber?.trim() ? <p>Reg. No: {doctor.registrationNumber}</p> : <Blank label="Reg. No:" />}
    {doctor.registrationCouncil?.trim() && <p>{doctor.registrationCouncil}</p>}</div>;
}

/** Round clinic stamp. Used only on a receipt, which the server issues only when nothing is owed. */
export function PaidStamp({ clinic, date }: { clinic: Letterhead; date: string }) {
  const name = clinic.displayName.toUpperCase();
  const size = Math.min(17, 330 / Math.max(name.length, 1));
  return <div className="sheet-stamp" role="img" aria-label={`Paid, ${clinic.displayName}, ${date}`}>
    <svg viewBox="0 0 200 200" aria-hidden="true"><defs><path id="stamp-top" d="M26 100a74 74 0 0 1 148 0" /><path id="stamp-foot" d="M17 100a83 83 0 0 0 166 0" /></defs>
      <circle cx="100" cy="100" r="96" /><circle cx="100" cy="100" r="91" className="is-thin" /><circle cx="100" cy="100" r="66" className="is-thin" />
      <text fontSize={size}><textPath href="#stamp-top" startOffset="50%" textAnchor="middle">{name}</textPath></text>
      <text fontSize="12"><textPath href="#stamp-foot" startOffset="50%" textAnchor="middle">PAYMENT RECEIVED</textPath></text></svg>
    <div>{clinic.logoUrl && <Logo key={clinic.logoUrl} url={clinic.logoUrl} name={clinic.displayName} />}<strong>PAID</strong><span>{date}</span></div>
  </div>;
}

function Logo({ url, name }: { url: string; name: string }) {
  const [failed, setFailed] = useState(false);
  return failed ? null : <img className="sheet-logo" src={url} alt={`${name} logo`} onError={() => setFailed(true)} />;
}

export function PrintSheet({ className, label, notice, title, person, reference, clinic, doctor, footer, children }: {
  className: string; label: string; notice: string; title: string; person: string; reference: ReactNode;
  clinic: Letterhead; doctor?: PrintedDoctor; footer: ReactNode; children: ReactNode;
}) {
  // The outer table exists so its head and foot repeat as the top and bottom margin of every printed page.
  // The patient's name sits in that head so a loose second page can still be identified.
  return <section className={`print-sheet ${className}`} aria-label={label}>
    <table className="sheet-frame" role="presentation"><thead><tr><td>{person}</td></tr></thead><tfoot><tr><td /></tr></tfoot><tbody><tr><td>
      <header className="sheet-head">
        {clinic.logoUrl && <Logo key={clinic.logoUrl} url={clinic.logoUrl} name={clinic.displayName} />}
        <div><h1>{clinic.displayName}</h1>
          {clinic.address && <p>{clinic.address}</p>}
          {clinic.phone && <p>Phone: {clinic.phone}</p>}
          {clinic.email && <p>Email: {clinic.email}</p>}
        </div>
        {doctor && <DoctorCredentials doctor={doctor} />}
      </header>
      <div className="sheet-title"><h2>{title}</h2><p>{reference}</p></div>
      {children}
      <footer className="sheet-foot"><p>{footer}</p><p><strong>{notice}</strong></p></footer>
    </td></tr></tbody></table>
  </section>;
}
