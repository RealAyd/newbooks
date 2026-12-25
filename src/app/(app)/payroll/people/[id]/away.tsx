import { away, ssp1 } from '../../do';
import { Choose, Ticked, When } from '@/components/choose';
import { Field, Form, Open, Over, Send } from '@/components/form';
import { box, ninoText } from '@/components/pay';
import { Table } from '@/components/table';
import { Facts, Note, Sect } from '@/components/ui';
import type { Ctx } from '@/server/context';
import type { Whole } from '@/server/domain/employees';
import { type Ssp1, ssp1For } from '@/server/domain/pay-papers';
import { type AbsenceRow, TOLD, employer } from '@/server/domain/pay-records';
import { LEAVE, type Leave, NO_SSP, isFamily } from '@/server/payroll/leave';
import { type Day, addDays, showDate } from '@/lib/dates';
import { money, sum } from '@/lib/money';
import { listed } from '@/lib/words';

const KINDS = Object.keys(LEAVE) as Leave[], PAID = KINDS.filter((k) => LEAVE[k].pay), FAMILY = KINDS.filter(isFamily);
/** What the date asked for with each kind of leave is, in a list. */
const ABOUT: Partial<Record<Leave, string>> = { maternity: 'Baby due', paternity: 'Baby due', shared: 'Baby due', adoption: 'Matched', bereavement: 'Bereavement on', neonatal: 'In neonatal care from' };
const FORM = 'https://www.gov.uk/government/publications/statutory-sick-pay-employee-not-entitled-form-for-employers';
const dates = (from: Day, to: Day | null): string => (to ? (to === from ? showDate(from) : `${showDate(from)} to ${showDate(to)}`) : `From ${showDate(from)}`);

function AwayForm({ p, a, now }: { p: Whole; a?: AbsenceRow; now: Day }) {
  const told = a?.why_not?.startsWith(TOLD) ? a.why_not.slice(TOLD.length) : null, moved = p.paidFrom > p.started;
  return <Form act={away} keep={!!a} label={a ? `${LEAVE[a.kind].name} from ${showDate(a.starts_on)}` : 'Time away'}><input type="hidden" name="id" value={p.id} />{a && <input type="hidden" name="absence" value={a.id} />}
    <Choose name="kind" label="Why they are away" value={a?.kind} none="Choose" list={KINDS.map((k) => ({ id: k, label: LEAVE[k].name }))}>
      <When is={KINDS.join(' ')}><div className="row"><Field label="First day away"><input type="date" name="from" defaultValue={a?.starts_on ?? now} required /></Field><Field label="Last day away" hint="Leave it empty until you know"><input type="date" name="to" defaultValue={a?.ends_on ?? ''} /></Field></div></When>
      {FAMILY.map((k) => <When key={k} is={k}><Field label={LEAVE[k].asks!}><input type="date" name="about" defaultValue={a?.kind === k ? a.about ?? '' : ''} required /></Field></When>)}
      <When is="shared"><Field label="Weeks of pay they can have" hint="What is left of the 39 weeks, as they and the other parent agreed"><input name="weeks" inputMode="numeric" className="n" defaultValue={a?.weeks ?? ''} required /></Field><div className="row"><Field label="First names of the other parent" hint="From the notice they gave you. HMRC asks for it once."><input name="partner_first" defaultValue={a?.partner_first ?? ''} maxLength={70} autoComplete="off" /></Field><Field label="Their last name"><input name="partner_last" defaultValue={a?.partner_last ?? ''} maxLength={70} autoComplete="off" /></Field><Field label="Their National Insurance number" hint="If they have one"><input name="partner_nino" defaultValue={ninoText(a?.partner_nino ?? null)} maxLength={13} autoComplete="off" /></Field></div></When>
      <When is="bereavement"><Ticked name="north" label="They work in Northern Ireland" hint="It has its own bereavement pay, which HMRC is told about separately." on={!!a?.ni_postcode}><Field label="Postcode of the place they work"><input name="ni_postcode" defaultValue={a?.ni_postcode ?? ''} maxLength={10} required autoComplete="off" /></Field><label className="tick"><input type="checkbox" name="miscarriage" value="yes" defaultChecked={!!a?.miscarriage} /><span>It is for a miscarriage</span></label></Ticked></When>
      <When is="neonatal"><Field label="Weeks of pay they can have" hint="One for each full week the baby spent in care, up to 12"><input name="weeks" inputMode="numeric" className="n" defaultValue={a?.weeks ?? ''} required /></Field></When>
      <When is={FAMILY.join(' ')}><p className="sub">Pay is for whole weeks, counted from the first day. A week they work in isn&apos;t paid, apart from keeping-in-touch days, which you don&apos;t need to record.</p></When>
      <When is={PAID.join(' ')}>
        <label className="tick"><input type="checkbox" name="full" value="yes" defaultChecked={a?.full_pay} /><span>They stay on full pay<small>Statutory pay is then part of it, and is still shown and counted.</small></span></label>
        <Ticked name="not" label="They can't have statutory pay" hint="NewBooks checks how long they have worked here and what they earned. Tick this for a reason it can't know." on={!!told}>
          <When is="sick"><Field label="Why not" hint="Form SSP1 gives the same reason"><select name="why_not" defaultValue={told ?? ''} required><option value="">Choose</option>{[...Object.keys(NO_SSP), ...(told && !(told in NO_SSP) ? [told] : [])].map((x) => <option key={x}>{x}</option>)}</select></Field></When>
          <When is={FAMILY.join(' ')}><Field label="Why not"><input name="why_not" defaultValue={told ?? ''} maxLength={200} required /></Field></When>
        </Ticked>
        <Field label="Average weekly earnings" hint="Leave it empty, and NewBooks works it out from what they were paid. Enter it if their earlier pay isn't here."><input name="average" inputMode="decimal" className="n" defaultValue={a?.awe_typed && a.awe !== null ? box(Math.round(a.awe / 10_000)) : ''} placeholder="0.00" /></Field>
      </When>
      {moved && <When is={PAID.join(' ')}><Field label={`Days of it already paid before ${showDate(p.paidFrom)}`} hint="Only if it began before their pay came here. Count working days for sick pay, and all seven days of the week for the others."><input name="had" inputMode="numeric" className="n" defaultValue={a?.had || ''} /></Field></When>}
    </Choose>
    <div className="buttons"><Send>{a ? 'Save the changes' : 'Record it'}</Send></div>
  </Form>;
}
/** What to write on HMRC's form SSP1, which only HMRC's own page can fill in. */
function Slip({ p, x, paye, us, run, now }: { p: Whole; x: Ssp1; paye: string | null; us: { name: string; address: string | null }; run: boolean; now: Day }) {
  const e = p.row, late = x.by < now;
  if (x.given) return <Sect title="Form SSP1"><p>{`They were given form SSP1 on ${showDate(x.given)}, because there is no sick pay from ${showDate(x.from)}.`}</p></Sect>;
  return <Sect title="Form SSP1"><Note tone="hold"><p><b>{x.from <= now ? `There is no sick pay from ${showDate(x.from)}.` : `Their sick pay ends, with nothing from ${showDate(x.from)}.`}</b>{` They need form SSP1 by ${showDate(x.by)}${late ? ', which has passed' : ''}, to claim a benefit instead. `}<a href={FORM} target="_blank" rel="noreferrer">Open the form on GOV.UK</a> and write this on it.</p></Note>
    <Facts items={[['Reason to tick', x.why], ['No sick pay on or after', showDate(x.from)], ['Sick pay paid', x.paid.length ? listed(x.paid.map((d) => dates(d.from, d.to))) : 'None'], ['Title', e.title], ['Surname', e.last_name], ['Other names', e.first_names], ['Address', [e.address, e.postcode].filter(Boolean).join(', ').replace(/\n/g, ', ')], ['National Insurance number', ninoText(e.nino)], ['Payroll number', e.number], ['Tax reference', paye], ['Employer', [us.name, us.address].filter(Boolean).join(', ').replace(/\n/g, ', ')]]} />
    {run && <Form act={ssp1} className="form below"><input type="hidden" name="absence" value={x.id} /><Field label="Day they had it"><input type="date" name="on" defaultValue={now} required /></Field><div className="buttons"><Send>I have given it to them</Send></div></Form>}</Sect>;
}

/** Sickness, family leave and anything else that changes what somebody is paid. */
export async function AwayView({ c, p, run }: { c: Ctx; p: Whole; run: boolean }) {
  const [forms, e] = await Promise.all([ssp1For(c, [p.id]), employer(c)]), rows = p.absenceRows.filter((a) => !a.void).sort((a, b) => (a.starts_on < b.starts_on ? 1 : -1)), lines = p.past.flatMap((x) => x.lines);
  const paid = (a: AbsenceRow): number => sum(lines.filter((l) => l.absenceId === a.id && l.kind !== 'away'), (l) => l.amount), paye = e?.paye_office ? `${e.paye_office}/${e.paye_reference}` : null;
  const recent = forms.filter((x) => { const a = rows.find((r) => r.id === x.id); return a && (!a.ends_on || a.ends_on >= addDays(c.today, -28)); });
  return <>
    {recent.map((x) => <Slip key={x.id} p={p} x={x} paye={paye} us={c.org} run={run} now={c.today} />)}
    <Sect title="Time away" lead={rows.length ? undefined : 'Holiday doesn\'t need to be here, because it doesn\'t change what they are paid. Sickness, family leave, unpaid leave and strikes do.'}>
      {rows.length > 0 && <Table caption="Time away" rows={rows} cols={[
        { key: 'kind', label: 'Why', cell: (a) => <>{LEAVE[a.kind].name}{a.about && <span className="sub">{`${ABOUT[a.kind]} ${showDate(a.about)}`}</span>}{a.kind === 'shared' && <span className="sub">{a.partner_last ? `Shared with ${[a.partner_first, a.partner_last].filter(Boolean).join(' ')}` : 'The other parent\'s name is still needed'}</span>}</> }, { key: 'dates', label: 'When', kind: 'date', cell: (a) => <>{a.ends_on && a.ends_on !== a.starts_on ? showDate(a.starts_on) : dates(a.starts_on, a.ends_on)}{a.ends_on !== a.starts_on && <span className="sub">{a.ends_on ? `to ${showDate(a.ends_on)}` : 'No last day yet'}</span>}</> },
        { key: 'pay', label: 'Pay', wide: true, cell: (a) => { const k = LEAVE[a.kind]; return !k.pay ? 'None for the days away' : <>{a.entitled ? k.pay : `No ${k.pay.toLowerCase()}`}{a.full_pay && ', on full pay'}{a.entitled && paid(a) > 0 && <span className="sub">{`${money(paid(a))} so far`}</span>}<span className="sub">{!a.entitled ? a.why_not?.replace(TOLD, '') : a.awe === null ? 'Their average earnings have to be entered, because there isn\'t enough of their pay here' : `Average earnings of ${money(Math.round(a.awe / 10_000))} a week: ${a.awe_how}`}</span></>; } },
        ...(run ? [{ key: 'do', label: '', cell: (a: AbsenceRow) => <div className="row-do"><Over label="Change" title={`${LEAVE[a.kind].name}, ${dates(a.starts_on, a.ends_on).replace(/^F/, 'f')}`}><AwayForm p={p} a={a} now={c.today} /></Over><Form act={away} className="plain-form" sure={`Take out ${LEAVE[a.kind].name.toLowerCase()} from ${showDate(a.starts_on)}? If it has been paid, their next pay takes it back.`}><input type="hidden" name="do" value="remove" /><input type="hidden" name="absence" value={a.id} /><Send kind="link">Take it out</Send></Form></div> }] : [])]} />}
      {run && <Open label="Record time away" kind={rows.length ? 'plain' : 'main'}><AwayForm p={p} now={c.today} /></Open>}
    </Sect>
  </>;
}
