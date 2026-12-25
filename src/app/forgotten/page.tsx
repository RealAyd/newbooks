import Link from 'next/link';
import { choosePassword, forgotten } from '../do';
import { Field, Form, Secret, Send } from '@/components/form';
import { linkWorks } from '@/server/auth';
import { db } from '@/server/db/client';
import { mailReady } from '@/server/domain/mail';
import { Query, query } from '@/server/session';

export default async function Forgotten({ searchParams }: { searchParams: Query }) {
  const q = await query(searchParams), good = q.key ? await linkWorks(await db(), q.key) : false, can = mailReady() && !!process.env.NEWBOOKS_URL;
  const [title, lead] = good ? ['Choose a new password', 'You will be signed in here, and signed out everywhere else.']
    : q.key ? ['That link has run out', 'Each link works once, for an hour. Ask for another and use the newest one.']
    : q.sent ? ['Check your email', 'If that address has an account here, a link is on its way. It works once, for an hour.']
    : ['Get back in', can ? 'Enter the email you sign in with. You will be sent a link to choose a new password.' : 'This copy of NewBooks can\'t send email. Ask whoever manages settings in your organisation to give you a new password. It takes them a moment, under People.'];
  return <main id="main" className="page narrow alone">
    <title>{`${title}, NewBooks`}</title>
    <header className="top"><Link className="back" href="/login">Back to sign in</Link><h1>{title}</h1><p className="lead">{lead}</p></header>
    {good ? <Form act={choosePassword}><input type="hidden" name="key" value={q.key} /><Secret label="New password" hint="At least ten characters. A few unrelated words are easy to remember and hard to guess." fresh autoFocus /><div className="buttons"><Send>Save and sign in</Send></div></Form>
      : can && !q.sent ? <Form act={forgotten}><Field label="Email"><input name="email" type="email" autoComplete="username" required /></Field><div className="buttons"><Send>Send the link</Send></div></Form> : null}
  </main>;
}
