import { notFound } from 'next/navigation';
import { answer } from './do';
import { Form, Send } from '@/components/form';
import { Note, Page } from '@/components/ui';
import { RETURN, isService, partyOf, practises, service } from '@/server/connect/services';
import { Query, query, screen } from '@/server/session';

export default async function Practice({ searchParams }: { searchParams: Query }) {
  const c = await screen(), { service: k = '', ...q } = await query(searchParams);
  if (!practises(c.org) || !isService(k) || (q.redirect_uri ?? q.return_uri ?? RETURN) !== RETURN) notFound();
  const s = service(k), who = partyOf(k), them = who.replace(/^Your/, 'your');
  return <Page narrow title={`${who} would ask you here`} lead={`${c.org.name} ${c.org.settings.trial ? 'is a trial copy' : 'is a demonstration'}, so NewBooks uses a practice copy of ${them} that is part of it. Nothing leaves, and nothing you do here is real.`}>
    <Note>{`With real records this would be ${them}'s own page. You would sign in there and agree. From then on, NewBooks ${s.what.charAt(0).toLowerCase()}${s.what.slice(1)} It never sees your password.`}</Note>
    <Form act={answer} label="Your answer"><input type="hidden" name="service" value={k} /><input type="hidden" name="query" value={new URLSearchParams(q).toString()} />
      <div className="buttons"><Send name="answer" value="yes">Agree</Send><Send kind="plain" name="answer" value="no">Don&apos;t agree</Send></div></Form>
  </Page>;
}
