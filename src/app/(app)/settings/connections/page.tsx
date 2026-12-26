import { ctClosed } from '@/server/domain/ct-filing';
import { check, end } from './do';
import { connect } from '../../tax/do';
import { Device } from '@/components/device';
import { Form, Send } from '@/components/form';
import { SettingsTabs } from '@/components/settings-tabs';
import { Table } from '@/components/table';
import { when } from '@/components/trail';
import { Empty, Facts, Go, Note, Page, Sect, Tell } from '@/components/ui';
import { type Link, calls, links, occasions } from '@/server/connect/links';
import { SERVICES, type ServiceKey, isTest, missing, practises, service } from '@/server/connect/services';
import { allowed, hasModule, usesCurrencies } from '@/server/context';
import { redirect } from 'next/navigation';
import { screen } from '@/server/session';
import { showDate } from '@/lib/dates';

const START: Partial<Record<ServiceKey, (f: FormData) => Promise<import('@/server/act').Said>>> = { hmrc_vat: connect };
/** Services with nothing to connect, because somebody signs in each time or because anybody may read them, and the page they are used on. */
const TYPED: Partial<Record<ServiceKey, { href: string; label: string }>> = { bank_pay: { href: '/payables/runs', label: 'Payment runs' }, hmrc_online: { href: '/payroll/hmrc', label: 'Reports to HMRC' }, hmrc_ct: { href: '/yearly', label: 'Yearly accounts' }, hmrc_rates: { href: '/rates', label: 'Exchange rates' } };
/** Services whose keys are asked for on the page that first needs them. */
const KEYED: Partial<Record<ServiceKey, { href: string; label: string; how: string }>> = { companies_house: { href: '/yearly', label: 'Yearly accounts', how: 'You give the presenter ID and code that Companies House gave you when you first send a set of accounts.' }, bank_feed: { href: '/banking/feeds', label: 'Bank feeds', how: 'Each bank is connected from the page for bank feeds, where you also say which account is which.' },
  xero: { href: '/migration', label: 'Move records in', how: 'It is connected from a move that leaves Xero, and NewBooks ends it once the balances are loaded.' },
  stripe: { href: '/banking/feeds', label: 'Bank feeds', how: 'You paste a key that can only read on the page for bank feeds, and say which bank account Stripe pays out to.' } };
function State({ l }: { l: Link }) {
  return <><Tell tone={l.status === 'on' ? (l.problem ? 'hold' : 'good') : 'bad'}>{l.status === 'on' ? (l.practice ? 'Connected to the practice copy' : isTest(l.service) ? 'Connected for testing' : 'Connected') : 'Has to be connected again'}</Tell>
    <Facts items={[['For', l.name], ['Since', `${when(l.started_at)}${l.by ? `, by ${l.by}` : ''}`], ['Last used', l.used_at ? when(l.used_at) : 'Not yet'], !!l.ends_on && l.status === 'on' && ['Lasts until', showDate(l.ends_on)]]} />
    {l.problem && <Note tone="bad">{l.problem}</Note>}</>;
}
export default async function Connections() {
  const c = await screen(), [on, all] = await Promise.all([links(c), calls(c, 200)]), log = occasions(all).slice(0, 20), manage = allowed(c, 'settings.manage');
  // Xero is only wanted while somebody moves in, so it is only listed while it is connected.
  const mine = (Object.keys(SERVICES) as ServiceKey[]).filter((k) => (START[k] || TYPED[k] || KEYED[k]) && (!service(k).module || hasModule(c.org, service(k).module!)) && allowed(c, service(k).may) && (k !== 'companies_house' || c.org.sector === 'business') && (k !== 'xero' || on.some((l) => l.service === 'xero')) && (k !== 'hmrc_rates' || usesCurrencies(c.org)));
  if (!mine.length && !manage) redirect('/not-allowed');
  return <Page title={manage ? 'Settings' : 'Connections'} lead={`Other services that NewBooks works with for ${c.org.name}. Each is only used for what it says here, and you can end it at any time.`}>
    {manage && <SettingsTabs on="connections" />}
    {practises(c.org) && <Note>{`${c.org.settings.trial ? 'This is a trial copy' : 'This is a demonstration'}, so everything here connects to practice copies that are part of NewBooks. Nothing leaves it.`}</Note>}
    {mine.map((k) => { const s = service(k), has = on.filter((l) => l.service === k), why = k === 'hmrc_ct' ? ctClosed(c) : missing(k, c.org);
      return <Sect key={k} title={s.name} lead={s.what}>
        {has.map((l) => <div key={l.id} className="stack"><State l={l} /><div className="buttons">{l.status === 'lapsed' && !why && START[k] && <Form act={START[k]} className="plain-form" label={`Connect to ${l.name} again`}><Send>Connect again</Send></Form>}<Form act={end} className="plain-form" label={`Disconnect from ${l.name}`} sure={`Disconnect from ${l.name}? NewBooks can't use it again until somebody connects it.`}><input type="hidden" name="id" value={l.id} /><Send kind="plain">Disconnect</Send></Form></div></div>)}
        {!has.length && (why ? <><Tell tone="quiet">Not available on this server yet</Tell><p className="sub">{why}</p></> : TYPED[k] ? <><Tell tone="good">Ready to use</Tell><p className="sub">There is nothing to connect.</p><div className="buttons"><Go plain href={TYPED[k].href}>{TYPED[k].label}</Go></div></> : KEYED[k] ? <><Tell tone="quiet">Not connected yet</Tell><p className="sub">{practises(c.org) && k === 'companies_house' ? 'It connects by itself the first time a set of accounts is sent.' : KEYED[k].how}</p><div className="buttons"><Go plain href={KEYED[k].href}>{KEYED[k].label}</Go></div></> : START[k] && <Form act={START[k]} label={`Connect to ${s.name}`}><div className="buttons"><Send>{`Connect to ${s.name.replace(/ for .*/, '')}`}</Send></div></Form>)}
        {k === 'hmrc_vat' && !why && isTest(k) && !practises(c.org) && <Form act={check} label="Check what HMRC is told"><Device /><p className="sub">Before it takes real returns, HMRC wants to see that software tells it the right things about each device. This asks its test service about the one you are using.</p><div className="buttons"><Send kind="plain">Check what HMRC is told</Send></div></Form>}
      </Sect>; })}
    <Sect title="What has been asked lately" lead="Every call to another service is noted here, but not what was sent or received.">
      {log.length ? <Table caption="Calls to other services" rows={log} keyOf={(_, i) => String(i)} cols={[{ key: 'at', label: 'When', cell: (r) => when(r.at) }, { key: 'service', label: 'Service', cell: (r) => (r.service in SERVICES ? service(r.service).name : r.service) }, { key: 'what', label: 'What for', wide: true, cell: (r) => <>{r.what}<details className="sub"><summary>{r.calls.length === 1 ? 'The call' : `The ${r.calls.length} calls`}</summary><ul className="calls">{r.calls.map((x, i) => <li key={i}>{`${x.method} ${x.address}`}<br />{`${x.problem ?? 'Answered'}, ${x.status ?? 'no answer'}, ${(x.ms / 1000).toFixed(1)} s${x.reference ? `, reference ${x.reference}` : ''}`}</li>)}</ul></details></> }, { key: 'status', label: 'Answer', cell: (r) => r.problem ?? 'Answered' }, { key: 'by', label: 'Who', cell: (r) => r.by ?? 'NewBooks' }]} /> : <Empty>Nothing yet.</Empty>}
    </Sect>
  </Page>;
}
