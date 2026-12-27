import { useState, type ReactNode } from 'react';

export interface Letterhead { displayName: string; address?: string | null; phone?: string | null; email?: string | null; logoUrl?: string | null }

const IST = 'Asia/Kolkata';
export function printDate(value: string): string {
  return new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric' }).format(new Date(`${value}T00:00:00Z`));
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

function Logo({ url, name }: { url: string; name: string }) {
  const [failed, setFailed] = useState(false);
  return failed ? null : <img className="sheet-logo" src={url} alt={`${name} logo`} onError={() => setFailed(true)} />;
}

export function PrintSheet({ className, label, notice, title, person, reference, clinic, footer, children }: {
  className: string; label: string; notice: string; title: string; person: string; reference: ReactNode;
  clinic: Letterhead; footer: ReactNode; children: ReactNode;
}) {
  // The outer table exists so its head and foot repeat as the top and bottom margin of every printed page.
  // The patient's name sits in that head so a loose second page can still be identified.
  return <section className={`print-sheet ${className}`} aria-label={label}>
    <table className="sheet-frame" role="presentation"><thead><tr><td>{person}</td></tr></thead><tfoot><tr><td /></tr></tfoot><tbody><tr><td>
      <header className="sheet-head">
        {clinic.logoUrl && <Logo key={clinic.logoUrl} url={clinic.logoUrl} name={clinic.displayName} />}
        <div><h1>{clinic.displayName}</h1>
          {clinic.address && <p>{clinic.address}</p>}
          {(clinic.phone || clinic.email) && <p>{[clinic.phone && `Phone: ${clinic.phone}`, clinic.email && `Email: ${clinic.email}`].filter(Boolean).join('  |  ')}</p>}
        </div>
      </header>
      <div className="sheet-title"><h2>{title}</h2><p>{reference}</p></div>
      {children}
      <footer className="sheet-foot"><p>{footer}</p><p><strong>{notice}</strong></p></footer>
    </td></tr></tbody></table>
  </section>;
}
