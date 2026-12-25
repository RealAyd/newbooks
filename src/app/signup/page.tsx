import Link from 'next/link';
import { redirect } from 'next/navigation';
import { setUp } from '../do';
import { Field, Form, Secret, Send } from '@/components/form';
import { signUpOpen } from '@/server/org';
import { signedIn } from '@/server/session';
import { MONTHS } from '@/lib/dates';

export default async function SignUp() {
  const here = await signedIn();
  if (!here && !signUpOpen()) redirect('/login');
  return <main id="main" className="page narrow alone">
    <title>Set up an organisation, NewBooks</title>
    <header className="top"><Link className="back" href={here ? '/' : '/login'}>{here ? 'Back to NewBooks' : 'Back to sign in'}</Link><h1>Set up an organisation</h1><p className="lead">You get a chart of accounts, two financial years, a bank account and one department straight away. All of it can be changed later, and your old records can be moved in and checked first.</p></header>
    <Form act={setUp}>
      {!here && <><div className="row"><Field label="Your name"><input name="name" autoComplete="name" required /></Field><Field label="Email"><input name="email" type="email" autoComplete="username" required /></Field></div>
        <Secret label="Password" hint="At least ten characters. A few unrelated words are easy to remember and hard to guess." fresh /></>}
      <Field label="Name of the organisation"><input name="org" required /></Field>
      <div className="row">
        <Field label="What it is" hint="An academy trust gets grant income, restricted funds and bursaries."><select name="sector" defaultValue="business"><option value="business">A company</option><option value="academy">An academy trust</option><option value="charity">A charity</option></select></Field>
        <Field label="Financial year starts in"><select name="start" defaultValue="4">{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</select></Field>
        <Field label="VAT number" hint="Leave empty if not registered."><input name="vat" /></Field>
      </div>
      <fieldset className="choices"><legend>Who will approve payments, bills and journals?</legend>
        <label className="tick"><input type="radio" name="approver" value="second" defaultChecked /><span>A second person, who I will add<small>Whoever prepares something can't approve it.</small></span></label>
        <label className="tick"><input type="radio" name="approver" value="me" /><span>I will, because I run everything by myself<small>You can approve what you prepared, and it is recorded that you did both. This stops as soon as someone else is able to.</small></span></label>
      </fieldset>
      <div className="buttons"><Send>Set up the organisation</Send></div>
    </Form>
  </main>;
}
