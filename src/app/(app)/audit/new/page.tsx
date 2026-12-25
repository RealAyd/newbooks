import { ask } from '../do';
import { Field, Form, Send } from '@/components/form';
import { Page } from '@/components/ui';
import { Query, query, screen } from '@/server/session';

export default async function NewRequest({ searchParams }: { searchParams: Query }) {
  await screen('audit.request', 'audit');
  const q = await query(searchParams), about = q.about?.slice(0, 60);
  return <Page title="Ask for something" back={{ href: '/audit', label: 'Audit requests' }} lead="Finance gets a task to answer it, due in five days." narrow>
    <Form act={ask} keep className="form">
      <Field label="What you need" wide><input name="title" required maxLength={160} placeholder="Evidence for the roof repair" defaultValue={about && `Evidence for ${about}`} /></Field>
      <Field label="The record it is about" hint="An invoice, order, delivery, payment, pay run or journal number. Leave it empty if there isn't one." wide><input name="reference" maxLength={60} autoComplete="off" defaultValue={about} /></Field>
      <Field label="Anything else finance should know" wide><textarea name="detail" rows={4} maxLength={2000} /></Field>
      <div className="buttons"><Send>Send the request</Send></div>
    </Form>
  </Page>;
}
