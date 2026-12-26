import Link from 'next/link';
import { redirect } from 'next/navigation';
import { signIn, signInAs } from '../do';
import { Field, Form, Secret, Send } from '@/components/form';
import { Note } from '@/components/ui';
import { demoPeople } from '@/server/auth';
import { ROLES, Role } from '@/server/context';
import { db } from '@/server/db/client';
import { signUpOpen } from '@/server/org';
import { Query, query, signedIn } from '@/server/session';
import { inside } from '@/lib/inside';

/** What each person's day looks like in NewBooks, so a visitor can choose whose to see. */
const SEES: Partial<Record<Role, string>> = {
  finance_assistant: 'Invoices are read and matched before the day starts', management_accountant: 'Reconciliations, accruals and variances, ready to check', finance_manager: 'Who is holding up what, and month end',
  finance_director: 'Risks, waste and what falls due', ceo: 'How the business is doing, in plain words', practice_accountant: 'Three clients on one page', budget_holder: 'What is left to spend', staff: 'Ask for things, and confirm they came',
  supplier: 'Where each invoice has got to', auditor: 'Evidence without the back and forth',
};
const ORDER: Role[] = ['finance_assistant', 'management_accountant', 'finance_manager', 'finance_director', 'ceo', 'practice_accountant', 'budget_holder', 'staff', 'supplier', 'auditor'];
/** The ten monitors, told in the paper colours each part of the form would have. */
const STORY: { part: string; title: string; no: string; lines: string[]; foot: string }[] = [
  { part: 'request', title: 'Requisition', no: 'REQ-00045', lines: ['Ten monitors', 'Within budget'], foot: 'Approved' },
  { part: 'order', title: 'Purchase order', no: 'PO-00045', lines: ['10 at £185.00', 'Sent'], foot: '£1,850.00' },
  { part: 'receipt', title: 'Goods received', no: 'GRN-00052', lines: ['8 arrived', '2 to follow'], foot: '£1,480.00' },
  { part: 'invoice', title: 'Invoice', no: 'ND-2005', lines: ['Billed for 10', 'Held'], foot: '£2,220.00' },
  { part: 'payment', title: 'Payment', no: 'Not yet', lines: ['Goes out when the last 2 are confirmed'], foot: 'Two approvals' },
];
export default async function Login({ searchParams }: { searchParams: Query }) {
  const q = await query(searchParams);
  if (await signedIn()) redirect(inside(q.next));
  const people = await demoPeople(await db()), first = people[0]?.org, here = people.filter((p) => p.org === first);
  // One person for each role, the busiest first, and everybody else a click away.
  const main = ORDER.flatMap((r) => here.filter((p) => p.role === r).slice(0, 1)), listed = new Set(here.map((p) => p.id));
  // Somebody with more than one organisation is listed once, at the first of them, which is where they are signed in.
  const rest = [...here.filter((p) => !main.includes(p)), ...people.filter((p) => !listed.has(p.id) && listed.add(p.id))];
  const person = (p: (typeof people)[number], elsewhere = false) => <li key={`${p.id}${p.org}`}><button name="person" value={p.id} type="submit"><b>{p.name}</b><span>{ROLES[p.role as Role]}{p.role === 'budget_holder' ? `, ${p.department}` : p.role === 'supplier' ? `, ${p.supplier}` : ''}</span><small>{elsewhere ? p.org : SEES[p.role as Role]}</small></button></li>;
  return <main id="main" className="door">
    <title>Sign in, NewBooks</title>
    <section className="door-story">
      <p className="brand">NewBooks</p>
      <h1>From requisition to audit, your finance work connected and automated.</h1>
      <ol className="fan" aria-label="Ten monitors are ordered and eight arrive">{STORY.map((s) => <li key={s.title} className={`slip part-${s.part}`}><div><span className="slip-top"><b>{s.title}</b><span className="serial">{s.no}</span></span><span className="slip-body">{s.lines.map((l) => <span key={l}>{l}</span>)}</span><span className="slip-foot"><b>{s.foot}</b></span></div></li>)}</ol>
      <p className="door-say">Ten monitors were ordered and eight came. Nobody ran a report to find out. NewBooks matched the paperwork, held the payment, asked the person who has the boxes, and wrote the reply to the supplier.</p>
    </section>
    <section className="door-in">
      {people.length > 0 && <div className="sect">
        <h2>Look around as someone else</h2>
        <p className="sect-lead">Calder &amp; Finch is an invented company with a real set of books. Choose whose day to see.</p>
        <Form act={signInAs} label="Demonstration people" className="people"><input type="hidden" name="next" value={q.next ?? ''} /><ul>{main.map((p) => person(p))}</ul>
          {rest.length > 0 && <details><summary>More people, a school trust, a bakery and a joiner</summary><ul>{rest.map((p) => person(p, p.org !== first))}</ul></details>}
        </Form>
      </div>}
      <div className="sect">
        <h2>{people.length ? 'Sign in to your own books' : 'Sign in'}</h2>
        {q.chosen && <Note tone="good">Your new password is saved. If you were invited to join an organisation, open that link again.</Note>}
        <Form act={signIn} label="Sign in"><input type="hidden" name="next" value={q.next ?? ''} />
          <Field label="Email"><input name="email" type="email" autoComplete="username" required /></Field>
          <Secret label="Password" />
          <div className="buttons"><Send>Sign in</Send><Link href="/forgotten">I've forgotten my password</Link>{signUpOpen() && <Link href="/signup">Set up a new organisation</Link>}</div>
        </Form>
      </div>
    </section>
  </main>;
}
