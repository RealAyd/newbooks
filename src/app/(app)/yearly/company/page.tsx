import { details, officer, removeOfficer } from '../do';
import { Field, Form, Open, Over, Send } from '@/components/form';
import { Facts, Page, Sect } from '@/components/ui';
import { allowed } from '@/server/context';
import { type OfficerRow, company, officers, registeredIn } from '@/server/domain/company';
import { screen } from '@/server/session';
import { showDate } from '@/lib/dates';

const WHAT = { director: 'Director', secretary: 'Company secretary' } as const;
function Person({ o }: { o?: OfficerRow }) {
  return <Form act={officer} label={o ? `Change ${o.name}` : 'Add somebody'}>{o && <input type="hidden" name="id" value={o.id} />}
    <div className="row"><Field label="Name" hint="As it is at Companies House"><input name="name" defaultValue={o?.name ?? ''} maxLength={120} required /></Field>
      <label className="field"><span>What they are</span><select name="role" defaultValue={o?.role ?? 'director'}><option value="director">Director</option><option value="secretary">Company secretary</option></select></label></div>
    <div className="row"><Field label="From"><input type="date" name="starts_on" defaultValue={o?.starts_on ?? ''} required /></Field><Field label="Until" hint="Empty while they still are"><input type="date" name="ends_on" defaultValue={o?.ends_on ?? ''} /></Field></div>
    <div className="buttons"><Send>{o ? 'Save' : 'Add them'}</Send></div></Form>;
}
export default async function TheCompany() {
  const c = await screen('tax.view', 'tax'), [co, people] = await Promise.all([company(c), officers(c)]), edit = allowed(c, 'tax.edit');
  return <Page title="The company" back={{ href: '/yearly', label: 'Yearly accounts' }} lead="What the yearly accounts and the tax return say about the company itself. Its name, number and address are the ones in Settings.">
    <Sect title="Details">
      <Facts items={[['Name', co.name], ['Company number', co.number || 'Not given yet. It goes in Settings.'], !!co.number && ['Registered in', registeredIn(co)],
        ...(edit ? [] : [['Formed on', co.formed_on ? showDate(co.formed_on) : 'Not given yet'], ['HMRC\'s reference', co.utr ?? 'Not given yet'], ['Limited by', co.limited_by === 'shares' ? 'Shares' : 'Guarantee'], ['What it does', co.activity || 'Not given yet'], ['Registered office', co.office.join(', ') || 'Not given yet']] as [string, string][])]} />
      {edit && <Form act={details} keep className="form below" label="The company's details">
        <div className="row"><Field label="The day it was formed" hint="On its certificate of incorporation"><input type="date" name="formed_on" defaultValue={co.formed_on ?? ''} required /></Field>
          <Field label="HMRC's reference for it" hint="The Unique Taxpayer Reference: ten digits, at the top of HMRC's letters about corporation tax"><input name="utr" defaultValue={co.utr ?? ''} inputMode="numeric" maxLength={20} autoComplete="off" /></Field>
          <label className="field"><span>Its members&apos; liability is limited by</span><select name="limited_by" defaultValue={co.limited_by}><option value="shares">Shares</option><option value="guarantee">Guarantee</option></select></label></div>
        <Field label="What it does" hint="One line, which goes in the accounts" wide><input name="activity" defaultValue={co.activity} maxLength={160} required /></Field>
        <Field label="Registered office" hint={`Leave this empty when it is the address in Settings${c.org.address ? `: ${c.org.address.split(/\r?\n/).join(', ')}` : ''}`} wide><textarea name="office" rows={3} defaultValue={co.own_office ?? ''} /></Field>
        <div className="buttons"><Send>Save the details</Send></div></Form>}
    </Sect>
    <Sect title="Directors and secretary" lead="Everybody who held office during a year is named in its accounts, and one of the directors signs them.">
      {people.length > 0 && <ul className="checks close">{people.map((o) => <li key={o.id}><span><b>{o.name}</b><small>{`${WHAT[o.role]} from ${showDate(o.starts_on)}${o.ends_on ? ` until ${showDate(o.ends_on)}` : ''}`}</small></span>
        {edit && <Over label="Change" title={o.name}><Person o={o} /><Form act={removeOfficer} className="below" label={`Remove ${o.name}`} sure={`Remove ${o.name}? Do this only when they were added by mistake. Somebody who has left keeps their place, with the day they left.`}><input type="hidden" name="id" value={o.id} /><div className="buttons"><Send kind="stop">Remove them</Send></div></Form></Over>}</li>)}</ul>}
      {!people.length && <p>Nobody is down yet.</p>}
      {edit && <Open label="Add somebody" open={!people.length}><Person /></Open>}
    </Sect>
  </Page>;
}
