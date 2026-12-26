import Link from 'next/link';
import type { ReactNode } from 'react';
import { accept } from '../do';
import { Field, Form, Secret, Send } from '@/components/form';
import { Note } from '@/components/ui';
import { ROLES } from '@/server/context';
import { linksFrom } from '@/server/core';
import { db } from '@/server/db/client';
import { invitation } from '@/server/invites';
import { Query, query, signedIn } from '@/server/session';

const GOOD = 'At least ten characters. A few unrelated words are easy to remember and hard to guess.';
const Alone = ({ title, lead, children }: { title: string; lead: string; children?: ReactNode }) => <main id="main" className="page narrow alone">
  <title>{`${title}, NewBooks`}</title>
  <header className="top"><Link className="back" href="/login">Go to sign in</Link><h1>{title}</h1><p className="lead">{lead}</p></header>
  {children}
</main>;

/** Where the link in an invitation leads. Opening it changes nothing, because some mail services open every link they carry. */
export default async function Join({ searchParams }: { searchParams: Query }) {
  const { key } = await query(searchParams), i = key ? await invitation(await db(), key) : null;
  if (!i) return <Alone title="That invitation doesn't work" lead="It has been used, withdrawn or replaced, or it has run out. Ask whoever sent it for a new one." />;
  const here = await signedIn(), them = !!here && here.userId === i.userId, asked = `${i.by ?? 'Somebody there'} has invited you to use NewBooks for ${i.org}, as ${ROLES[i.role].toLowerCase()}.`;
  const fill = (inside: ReactNode, beside?: ReactNode) => <Form act={accept} label={`Join ${i.org}`}><input type="hidden" name="key" value={key} />{inside}<div className="buttons"><Send>{`Join ${i.org}`}</Send>{beside}</div></Form>;
  if (i.account === 'demo') return <Alone title={`Join ${i.org}`} lead={asked}><Note tone="hold">{`${i.email} belongs to one of the demonstration's people, who can't be given access to anything else. Ask for an invitation to another address.`}</Note></Alone>;
  if (them && i.account === 'own') return <Alone title={`Join ${i.org}`} lead={`${asked} You are signed in as ${here.userName}, and you can move between your organisations from the menu.`}>{fill(<input type="hidden" name="mine" value="yes" />)}</Alone>;
  return <Alone title={`Join ${i.org}`} lead={`${asked} ${i.account === 'none' ? `You will sign in with ${i.email}.` : i.account === 'own' ? `You already use NewBooks with ${i.email}, so enter your password.` : `${i.email} already has a password that somebody else set, and it works once more. Enter it, and choose your own.`}`}>
    {here && !them && <Note tone="hold">{`You are signed in as ${here.userName}. Joining signs you in as ${i.name} instead.`}</Note>}
    {i.account === 'none' ? fill(<><Field label="Your name"><input name="name" defaultValue={i.name} autoComplete="name" maxLength={120} required /></Field><Secret label="Choose a password" hint={GOOD} fresh /></>)
      : i.account === 'own' ? fill(<Secret label="Your password" hint={linksFrom() ? undefined : 'If you have forgotten it, ask whoever runs this copy of NewBooks for a new one.'} />, linksFrom() && <Link href="/forgotten">I&apos;ve forgotten my password</Link>)
      : fill(<><Secret label="The password you were given" /><Secret name="next" label="Choose your own password" hint={GOOD} fresh /></>)}
  </Alone>;
}
