'use client';
import { createContext, useContext, useEffect, useId, useRef, useState, useTransition, type FormEvent, type ReactNode } from 'react';
import type { Said } from '@/server/act';
import { SIGNED_OUT } from '@/lib/words';

const Busy = createContext(false);
/** Confirms something in the corner of the screen, even when the form that did it has gone. */
export const tell = (text: string): void => { window.dispatchEvent(new CustomEvent('newbooks', { detail: text })); };

/** Gives the person a file that the server has just made, under its own name. */
function keepFile(f: NonNullable<Said['save']>): void {
  const at = URL.createObjectURL(new Blob([f.text], { type: `${f.type};charset=utf-8` })), a = document.createElement('a');
  a.href = at; a.download = f.name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(at), 60_000);
}

/** Whether something couldn't be sent because the person's sign-in has ended. src/proxy.ts and src/server/front.ts both say so in these words. */
export const signedOut = (x: unknown): boolean => x instanceof Error && x.message === SIGNED_OUT;

type Action = (f: FormData) => Promise<Said>;
export function Form({ act, children, className, keep, sure, label }: { act: Action; children: ReactNode; className?: string; /** Leaves the values in place afterwards, for settings. */ keep?: boolean; /** Asked before anything that can't be undone. */ sure?: string; label?: string }) {
  const [busy, start] = useTransition(), [error, setError] = useState<string>(), [shown, show] = useState<NonNullable<Said['show']>>(), note = useRef<HTMLParagraphElement>(null), late = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => { if (error) note.current?.focus(); }, [error]);
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy || (sure && !window.confirm(sure))) return;
    const form = e.currentTarget, data = new FormData(form, (e.nativeEvent as SubmitEvent).submitter);
    // A second try replaces what the first one said, wherever that was going to be shown.
    setError(undefined); clearTimeout(late.current);
    start(async () => {
      let r: Said | undefined;
      try { r = await act(data); } catch (x) { if (String((x as { digest?: string })?.digest ?? '').startsWith('NEXT_')) throw x; r = { error: signedOut(x) ? SIGNED_OUT : 'NewBooks couldn\'t be reached, so nothing was saved. Check your connection and try again.' }; }
      if (r?.leave) { window.location.assign(r.leave); return new Promise<void>(() => undefined); }
      if (r?.error) {
        const why = r.error; setError(why);
        // What went wrong can change the page so that this form is no longer on it.
        late.current = setTimeout(() => { if (!form.isConnected) tell(why); }, 400);
      }
      else if (r?.show) show(r.show);
      else if (r) { if (r.save) keepFile(r.save); if (r.done) tell(r.done); if (!keep) form.reset(); form.dispatchEvent(new Event('sent', { bubbles: true })); }
    });
  };
  if (shown) return <PassOn {...shown} done={() => show(undefined)} />;
  return <form action={act as unknown as (f: FormData) => void} onSubmit={submit} className={className ?? 'form'} aria-label={label} aria-busy={busy}>
    <Busy.Provider value={busy}>{error && <p ref={note} tabIndex={-1} role="alert" className="note bad">{error}</p>}{children}</Busy.Provider>
  </form>;
}
/** A link that the person has to give to somebody else. It takes the place of the form that made it, until they say they have finished with it. */
function PassOn({ text, link, done }: { text: string; link: string; done: () => void }) {
  const box = useRef<HTMLInputElement>(null), [copied, set] = useState(false), full = new URL(link, window.location.href).href;
  useEffect(() => { box.current?.focus(); box.current?.select(); }, []);
  const copy = async () => {
    box.current?.select();
    // Browsers only offer the first way over HTTPS.
    try { await navigator.clipboard.writeText(full); set(true); } catch { set(document.execCommand('copy')); }
  };
  return <div className="note good pass-on" role="status">
    <p>{text}</p>
    <label className="field"><span>Their link</span><input ref={box} readOnly value={full} onFocus={(e) => e.currentTarget.select()} /></label>
    <div className="buttons"><button type="button" className="btn main" onClick={copy}>{copied ? 'Copied' : 'Copy the link'}</button><button type="button" className="btn" onClick={(e) => { e.currentTarget.dispatchEvent(new Event('sent', { bubbles: true })); done(); }}>Done</button></div>
  </div>;
}
export function Send({ children, kind = 'main', name, value, small }: { children: ReactNode; kind?: 'main' | 'plain' | 'stop' | 'link'; name?: string; value?: string; small?: boolean }) {
  const busy = useContext(Busy);
  return <button type="submit" name={name} value={value} disabled={busy} className={`btn ${kind}${small ? ' small' : ''}`}>{children}</button>;
}
/** Shows a form only when it is wanted, so a page of facts isn't crowded with boxes to fill in. */
export function Open({ label, children, kind = 'plain', open = false, small }: { label: string; children: ReactNode; kind?: 'main' | 'plain' | 'stop' | 'link'; open?: boolean; small?: boolean }) {
  const [on, set] = useState(open), id = useId(), box = useRef<HTMLDivElement>(null);
  useEffect(() => { const b = box.current, shut = () => set(false); b?.addEventListener('sent', shut); return () => b?.removeEventListener('sent', shut); }, [on]);
  useEffect(() => { if (on && !open) box.current?.querySelector<HTMLElement>('input:not([type=hidden]),select,textarea')?.focus(); }, [on, open]);
  return <div className={on ? 'open on' : 'open'}><button type="button" className={`btn ${kind}${small ? ' small' : ''}`} aria-expanded={on} aria-controls={id} onClick={() => set(!on)}>{on ? 'Close' : label}</button>{on && <div id={id} ref={box} className="open-box">{children}</div>}</div>;
}
/** The same, shown over the page. It is for a form that starts from a row of a table, where there is no room to open one. */
export function Over({ label, title, children, lead }: { label: string; /** What the form is about, because the row can't be seen behind it. */ title: string; children: ReactNode; lead?: ReactNode }) {
  const [on, set] = useState(false), box = useRef<HTMLDialogElement>(null), id = useId();
  useEffect(() => {
    const d = box.current;
    if (!on || !d) return;
    const shut = () => d.close(), gone = () => set(false);
    d.addEventListener('sent', shut); d.addEventListener('close', gone);
    if (!d.open) d.showModal();
    d.querySelector<HTMLElement>('form input:not([type=hidden]), form select, form textarea')?.focus();
    return () => { d.removeEventListener('sent', shut); d.removeEventListener('close', gone); };
  }, [on]);
  return <><button type="button" className="btn link" aria-haspopup="dialog" onClick={() => set(true)}>{label}</button>
    {on && <dialog ref={box} className="over" aria-labelledby={id}><div className="over-top"><h2 id={id}>{title}</h2><button type="button" className="btn link" onClick={() => box.current?.close()}>Close</button></div>{lead && <p className="sect-lead">{lead}</p>}{children}</dialog>}</>;
}
export function Field({ label, hint, children, wide }: { label: string; hint?: ReactNode; children: ReactNode; wide?: boolean }) {
  return <label className={wide ? 'field wide' : 'field'}><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
}
/** The notices that confirm a change. One is also passed along when a change ends on another page. */
export function Notices({ first }: { first?: string }) {
  const [text, set] = useState<string>();
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    const show = (s: string) => { clearTimeout(t); set(s); t = setTimeout(() => set(undefined), 7000); };
    const on = (e: Event) => show((e as CustomEvent<string>).detail);
    window.addEventListener('newbooks', on);
    return () => { clearTimeout(t); window.removeEventListener('newbooks', on); };
  }, []);
  useEffect(() => { if (!first) return; document.cookie = 'newbooks_said=; path=/; max-age=0'; tell(first); }, [first]);
  return <div className="notices" role="status">{text && <p>{text}<button type="button" onClick={() => set(undefined)}><span className="unseen">Dismiss</span><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg></button></p>}</div>;
}
/** Sends a GET form as soon as a choice changes. */
export function Filters({ children, action }: { children: ReactNode; action: string }) {
  return <form className="filters" action={action} onChange={(e) => { const t = e.target as unknown as HTMLInputElement; if (t.tagName === 'SELECT' || t.type === 'checkbox') e.currentTarget.requestSubmit(); }}>{children}</form>;
}
/** Letters and digits that can't be mistaken for each other when a password is read out. */
const CLEAR = 'abcdefghjkmnpqrstuvwxyz23456789';
const suggestion = (): string => { const b = crypto.getRandomValues(new Uint32Array(15)); return Array.from(b, (n, i) => (i && i % 5 === 0 ? '-' : '') + CLEAR[n % CLEAR.length]).join(''); };
/** A password that can be shown, so a typing mistake is found before it is saved. */
export function Secret({ label, name = 'password', hint, fresh, suggest, autoFocus, apart }: { label: string; name?: string; hint?: ReactNode; /** It belongs to another service, so a browser isn't asked to fill in the one for NewBooks. */ apart?: boolean; /** They are choosing it now, not remembering it. */ fresh?: boolean; /** Offers one, for a password chosen on someone else's behalf. */ suggest?: boolean; autoFocus?: boolean }) {
  const [on, set] = useState(false), id = useId(), box = useRef<HTMLInputElement>(null);
  const offer = () => { set(true); if (box.current) box.current.value = suggestion(); };
  return <div className="field secret"><label htmlFor={id}>{label}</label><span><input ref={box} id={id} name={name} type={on ? 'text' : 'password'} autoComplete={apart ? 'off' : fresh ? 'new-password' : 'current-password'} minLength={fresh ? 10 : undefined} maxLength={200} required autoFocus={autoFocus} spellCheck={false} autoCapitalize="none" /><button type="button" className="btn small" aria-pressed={on} onClick={() => set(!on)}>{on ? 'Hide' : 'Show'}</button>{suggest && <button type="button" className="btn small" onClick={offer}>Suggest one</button>}</span>{hint && <small>{hint}</small>}</div>;
}
