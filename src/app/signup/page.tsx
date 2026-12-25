import Link from 'next/link';
import { redirect } from 'next/navigation';
import { setUp } from '../do';
import { Field, Form, Send } from '@/components/form';
import { signUpOpen } from '@/server/org';
import { signedIn } from '@/server/session';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export default async function SignUp() {
  const here = await signedIn();
  if (!here && !signUpOpen()) redirect('/login');
  return <main id="main" className="page narrow alone">
    <title>Set up an organisation, NewBooks</title>
    <header className="top"><Link className="back" href={here ? '/' : '/login'}>{here ? 'Back to NewBooks' : 'Back to sign in'}</Link><h1>Set up an organisation</h1><p className="lead">You get a chart of accounts, two financial years, a bank account and one department straight away. All of it can be changed later, and your old records can be moved in and checked first.</p></header>
    <Form act={setUp}>
      {!here && <><div className="row"><Field label="Your name"><input name="name" autoComplete="name" required /></Field><Field label="Email"><input name="email" type="email" autoComplete="username" required /></Field></div>
        <Field label="Password" hint="At least ten characters."><input name="password" type="password" autoComplete="new-password" minLength={10} required /></Field></>}
      <Field label="Name of the organisation"><input name="org" required /></Field>
      <div className="row">
        <Field label="What it is" hint="An academy trust gets grant income, restricted funds and bursaries."><select name="sector" defaultValue="business"><option value="business">A company</option><option value="academy">An academy trust</option><option value="charity">A charity</option></select></Field>
        <Field label="Financial year starts in"><select name="start" defaultValue="4">{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</select></Field>
        <Field label="VAT number" hint="Leave empty if not registered."><input name="vat" /></Field>
      </div>
      <p className="note">You will need a second person before you can pay suppliers. NewBooks never lets one person prepare a payment and approve it.</p>
      <div className="buttons"><Send>Set up the organisation</Send></div>
    </Form>
  </main>;
}
