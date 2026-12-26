import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import { finishSetUp, setUp } from '../do';
import { Field, Form, Secret, Send } from '@/components/form';
import { Note } from '@/components/ui';
import { linksFrom } from '@/server/core';
import { db } from '@/server/db/client';
import { cantAdd, signUpOpen } from '@/server/org';
import { Query, query, signedIn } from '@/server/session';
import { askedFor } from '@/server/signups';
import { MONTHS } from '@/lib/dates';

const GOOD = 'At least ten characters. A few unrelated words are easy to remember and hard to guess.';

export default async function SignUp({ searchParams }: { searchParams: Query }) {
  const q = await query(searchParams), here = await signedIn(), byEmail = !here && !!linksFrom();
  const page = (title: string, lead: string, children?: ReactNode) => <main id="main" className="page narrow alone">
    <title>{`${title}, NewBooks`}</title>
    <header className="top"><Link className="back" href={here ? '/' : '/login'}>{here ? 'Back to NewBooks' : 'Back to sign in'}</Link><h1>{title}</h1><p className="lead">{lead}</p></header>
    {children}
  </main>;
  if (q.key) {
    const a = await askedFor(await db(), q.key);
    if (!a) return page('That link has run out', 'Each link works once, for a day. Fill in the form again, and you will be sent another.', signUpOpen() && <p><Link href="/signup">Set up an organisation</Link></p>);
    return page('Choose a password', `You will sign in with ${a.email}. ${a.organisation.name} is then ready, with you as its finance director.`, <>
      {here && <Note tone="hold">{`You are signed in as ${here.userName}. Finishing this signs you in as ${a.name} instead.`}</Note>}
      <Form act={finishSetUp}><input type="hidden" name="key" value={q.key} /><Secret label="Password" hint={GOOD} fresh autoFocus /><div className="buttons"><Send>Set up the organisation</Send></div></Form></>);
  }
  if (!here && !signUpOpen()) redirect('/login');
  if (q.sent && !here) return page('Check your email', 'An email is on its way to the address you gave. Open the link in it to choose a password and finish. It works once, for a day.');
  const why = here && (await cantAdd(await db(), here.userId!));
  if (why) return page('Set up an organisation', why);
  return page('Set up an organisation', 'You get a chart of accounts, two financial years, a bank account and one department straight away. All of it can be changed later, and your old records can be moved in and checked first.', <Form act={setUp}>
    {!here && <><div className="row"><Field label="Your name"><input name="name" autoComplete="name" maxLength={120} required /></Field><Field label="Email" hint={byEmail && 'You will be sent a link to choose a password and finish.'}><input name="email" type="email" autoComplete="username" maxLength={200} required /></Field></div>
      {!byEmail && <Secret label="Password" hint={GOOD} fresh />}</>}
    <Field label="Name of the organisation"><input name="org" maxLength={200} required /></Field>
    <div className="row">
      <Field label="What it is" hint="An academy trust gets grant income, restricted funds and bursaries."><select name="sector" defaultValue="business"><option value="business">A company</option><option value="academy">An academy trust</option><option value="charity">A charity</option></select></Field>
      <Field label="Financial year starts in"><select name="start" defaultValue="4">{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</select></Field>
      <Field label="VAT number" hint="Leave empty if not registered."><input name="vat" /></Field>
    </div>
    <fieldset className="choices"><legend>Who will approve payments, bills and journals?</legend>
      <label className="tick"><input type="radio" name="approver" value="second" defaultChecked /><span>A second person, who I will invite<small>Whoever prepares something can&apos;t approve it.</small></span></label>
      <label className="tick"><input type="radio" name="approver" value="me" /><span>I will, because I run everything by myself<small>You can approve what you prepared, and it is recorded that you did both. This stops as soon as someone else is able to.</small></span></label>
    </fieldset>
    <div className="buttons"><Send>{byEmail ? 'Email me the link' : 'Set up the organisation'}</Send></div>
  </Form>);
}
