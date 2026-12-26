import Link from 'next/link';
import type { ReactNode } from 'react';
import { HOME, cash } from '@/lib/currency';
import { money } from '@/lib/money';

export type Tone = 'good' | 'wait' | 'hold' | 'bad' | 'quiet';
/** Paper colours of a multi-part form. Each kind of document keeps its colour everywhere. */
export type Part = 'request' | 'order' | 'receipt' | 'invoice' | 'credit' | 'payment' | 'bank' | 'sale' | 'journal' | 'plain';

const GLYPH: Record<Tone, ReactNode> = {
  good: <path d="M3.2 8.4l3 3 6.6-7" />, wait: <><circle cx="8" cy="8" r="5.6" /><path d="M8 4.8V8l2.2 1.6" /></>, hold: <><path d="M5.6 4v8" /><path d="M10.4 4v8" /></>,
  bad: <><path d="M4.2 4.2l7.6 7.6" /><path d="M11.8 4.2l-7.6 7.6" /></>, quiet: <path d="M4.5 8h7" />,
};
export const Mark = ({ tone }: { tone: Tone }) => <svg className={`mark ${tone}`} viewBox="0 0 16 16" aria-hidden="true">{GLYPH[tone]}</svg>;

type Known = Record<string, [string, Tone]>;
const SAYS: Record<string, Known> = {
  requisition: { draft: ['Draft', 'quiet'], submitted: ['Waiting for approval', 'wait'], quotes: ['Waiting for quotes', 'hold'], approved: ['Approved', 'good'], rejected: ['Declined', 'bad'], ordered: ['Ordered', 'good'], cancelled: ['Cancelled', 'quiet'] },
  po: { open: ['Waiting for delivery', 'wait'], part_received: ['Partly delivered', 'hold'], received: ['Delivered', 'good'], closed: ['Closed', 'quiet'], cancelled: ['Cancelled', 'quiet'] },
  ap_invoice: { captured: ['Being checked', 'wait'], on_hold: ['On hold', 'hold'], approval: ['Waiting for approval', 'wait'], posted: ['Approved', 'good'], paid: ['Paid', 'good'], rejected: ['Rejected', 'bad'], disputed: ['In dispute', 'hold'], credit: ['Not used yet', 'wait'], used: ['Used', 'good'] },
  run: { proposed: ['Waiting for approval', 'wait'], approved: ['Approved, not paid yet', 'wait'], released: ['Paid', 'good'], cancelled: ['Cancelled', 'quiet'], declined: ['Declined', 'bad'] },
  sale: { draft: ['Draft', 'quiet'], issued: ['Waiting to be paid', 'wait'], credit: ['Not used yet', 'wait'], used: ['Used', 'good'], paid: ['Paid', 'good'], written_off: ['Written off', 'bad'], late: ['Late', 'bad'], disputed: ['In dispute', 'hold'] },
  journal: { draft: ['Draft', 'quiet'], pending: ['Waiting for approval', 'wait'], posted: ['Posted', 'good'], rejected: ['Declined', 'bad'], withdrawn: ['Withdrawn', 'quiet'] },
  period: { open: ['Open', 'wait'], closed: ['Closed', 'good'] },
  message: { received: ['Received', 'quiet'], draft: ['Ready to check', 'wait'], unsent: ['Not sent', 'hold'], queued: ['Waiting to send', 'wait'], sent: ['Sent', 'good'], failed: ['Couldn\'t be sent', 'bad'], discarded: ['Discarded', 'quiet'] },
  transfer: { requested: ['Waiting for approval', 'wait'], approved: ['Approved', 'good'], rejected: ['Declined', 'bad'], withdrawn: ['Withdrawn', 'quiet'] },
  audit: { open: ['Waiting for an answer', 'wait'], answered: ['Answered', 'good'], closed: ['Closed', 'quiet'] },
  bursary: { assessed: ['Waiting for approval', 'wait'], approved: ['Approved', 'good'], rejected: ['Declined', 'bad'], withdrawn: ['Withdrawn', 'quiet'] },
  contract: { undecided: ['No decision yet', 'wait'], renew: ['Renew', 'good'], renegotiate: ['Renegotiate', 'hold'], end: ['End', 'quiet'] },
  pay_run: { draft: ['Being checked', 'wait'], submitted: ['Waiting for approval', 'wait'], approved: ['Approved, not paid yet', 'wait'], paid: ['Paid', 'good'], cancelled: ['Cancelled', 'quiet'] },
  migration: { preparing: ['Preparing', 'wait'], rehearsed: ['Rehearsed', 'good'], committed: ['Moved in', 'good'] },
};
export function Status({ of, is, children }: { of: keyof typeof SAYS; is: string; children?: ReactNode }) {
  const [label, tone] = SAYS[of]?.[is] ?? [is, 'quiet' as Tone];
  return <span className={`status ${tone}`}><Mark tone={tone} />{children ?? label}</span>;
}
/** Where a sales invoice or credit note stands today. */
export const saleState = (i: { kind: string; status: string; disputed: boolean; due_date: string }, left: number, today: string): string => (i.disputed ? 'disputed' : i.kind === 'credit_note' && i.status === 'paid' ? 'used' : i.status !== 'issued' ? i.status : i.kind === 'credit_note' ? 'credit' : left > 0 && i.due_date < today ? 'late' : 'issued');
/** The same for a supplier's. A credit note is never paid: it comes off a payment, or they give the money back. */
export const billState = (i: { kind: string; status: string; disputed: boolean }): string => (i.disputed && i.status !== 'paid' ? 'disputed' : i.kind !== 'credit_note' ? i.status : i.status === 'posted' ? 'credit' : i.status === 'paid' ? 'used' : i.status);
/** A payment run that its approver turned down can't be told from one its preparer cancelled by its status alone. */
export const runState = (r: { status: string; declined_by: string | null }): string => (r.declined_by ? 'declined' : r.status);
/** Some messages are written for somebody to check. Anything else that is still a draft had nowhere to go. */
export const messageState = (m: { kind: string; status: string }): string => (m.status === 'draft' && !['enquiry_reply', 'about_bill'].includes(m.kind) ? 'unsent' : m.status);
export const statusLabel = (of: string, is: string): string => SAYS[of]?.[is]?.[0] ?? is;
export const Tell = ({ tone, children }: { tone: Tone; children: ReactNode }) => <span className={`status ${tone}`}><Mark tone={tone} />{children}</span>;

export function Page({ title, lead, actions, children, back, narrow }: { title: string; lead?: ReactNode; actions?: ReactNode; children: ReactNode; back?: { href: string; label: string }; narrow?: boolean }) {
  return <div className={narrow ? 'page narrow' : 'page'}>
    <title>{`${title}, NewBooks`}</title>
    <header className="top">
      {back && <Link className="back" href={back.href}>{back.label}</Link>}
      <div className="top-row"><h1>{title}</h1>{actions && <div className="actions">{actions}</div>}</div>
      {lead && <p className="lead">{lead}</p>}
    </header>
    {children}
  </div>;
}
/** The head of a document, printed on the paper colour of that part of the form. */
export function Head({ part, kind, number, title, lead, actions, back, status }: { part: Part; kind: string; number?: string | null; title: string; lead?: ReactNode; actions?: ReactNode; back?: { href: string; label: string }; status?: ReactNode }) {
  return <header className={`doc-head part-${part}`}>
    <title>{`${number ?? title}, NewBooks`}</title>
    {back && <Link className="back" href={back.href}>{back.label}</Link>}
    <div className="doc-line"><span>{kind}</span>{number && <span className="serial">{number}</span>}</div>
    <div className="top-row"><h1>{title}</h1>{actions && <div className="actions">{actions}</div>}</div>
    <div className="doc-foot">{status}{lead && <p>{lead}</p>}</div>
  </header>;
}
export function Sect({ title, aside, children, id, lead }: { title?: string; aside?: ReactNode; children: ReactNode; id?: string; lead?: ReactNode }) {
  return <section className="sect" id={id}>{(title || aside) && <div className="sect-top">{title && <h2>{title}</h2>}{aside && <div className="aside">{aside}</div>}</div>}{lead && <p className="sect-lead">{lead}</p>}{children}</section>;
}
/** An address too long for its space is broken after the @, not in the middle of a word. */
const inPlace = (v: ReactNode): ReactNode => { const at = typeof v === 'string' && !v.includes(' ') ? v.indexOf('@') : -1; return at > 0 ? <>{(v as string).slice(0, at + 1)}<wbr />{(v as string).slice(at + 1)}</> : v; };
export function Facts({ items }: { items: ([string, ReactNode] | null | false | undefined)[] }) {
  return <dl className="facts">{items.filter((x): x is [string, ReactNode] => !!x && x[1] !== null && x[1] !== undefined && x[1] !== '' && x[1] !== false).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{inPlace(v)}</dd></div>)}</dl>;
}
export const Go = ({ href, children, plain }: { href: string; children: ReactNode; plain?: boolean }) => <Link className={plain ? 'btn' : 'btn main'} href={href}>{children}</Link>;
/** A plain download. It must not be fetched ahead of time, so it isn't a Link. */
export const Get = ({ href, plain, children }: { href: string; /** A link rather than a button, for use inside a table. */ plain?: boolean; children: ReactNode }) => <a className={plain ? undefined : 'btn'} href={href} download>{children}</a>;
/** An amount in a table, in pounds. One that was in another currency says so underneath. */
export const Amount = ({ pounds, own, currency }: { pounds: number; own: number | null | undefined; currency: string | null | undefined }) => <>{money(pounds, { symbol: false })}{currency && currency !== HOME && own != null && <span className="sub">{cash(own, currency)}</span>}</>;
export const Empty = ({ children }: { children: ReactNode }) => <p className="empty">{children}</p>;
export const Note = ({ children, tone = 'plain' }: { children: ReactNode; tone?: 'plain' | 'hold' | 'bad' | 'good' }) => <div className={`note ${tone}`}>{children}</div>;
/** Views of one list. They are links, so each view can be bookmarked. */
export function Tabs({ items, on, label }: { items: { href: string; label: string; count?: number; key: string }[]; on: string; label: string }) {
  return <nav className="tabs" aria-label={label}>{items.map((t) => <Link key={t.key} href={t.href} aria-current={t.key === on ? 'page' : undefined}>{t.label}{t.count !== undefined && <span className="count">{t.count}</span>}</Link>)}</nav>;
}
/** How much of a budget is used, promised and left. The words beside it carry the same facts. */
export function Meter({ used, promised, of }: { used: number; promised: number; of: number }) {
  const all = Math.max(of, used + promised, 1), w = (n: number) => `${Math.max(0, (n / all) * 100)}%`;
  return <span className={used + promised > of ? 'meter over' : 'meter'} aria-hidden="true"><i style={{ width: w(used) }} /><b style={{ width: w(promised) }} />{used + promised > of && of > 0 && <em style={{ left: w(of) }} />}</span>;
}
