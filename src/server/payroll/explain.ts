import { FREQUENCIES, taxPeriod } from './calendar';
import { ORDERS, OrderKind, PENSION_ON, loanFree } from './deductions';
import { LETTERS, Limits, nicParts, partYear } from './ni';
import { readCode } from './paye';
import { LINES, Slip, SlipIn } from './slip';
import { money, sum } from '@/lib/money';
import { listed } from '@/lib/words';

/** How a payslip was worked out, step by step, in words and figures. It is made from what went into the payslip, and kept with it. */
export interface Step { label: string; amount?: number; note?: string; items?: { text: string; amount: number }[]; total?: boolean }
export interface Working { title: string; steps: Step[] }
export interface Names { orders: Map<string, { payee: string; kind: OrderKind }>; /** Why nothing goes to a pension, when nothing does. */ noPension: string }

const rate = (bp: number): string => `${bp / 100}%`, some = <T>(xs: (T | 0 | false | null | undefined | '')[]): T[] => xs.filter(Boolean) as T[];
const overText = (days: number): string => (days % 7 ? `${days} days` : days === 7 ? 'a week' : `${days / 7} weeks`);
const lengthOf = (n: number, of: 12 | 52): string => `${n} ${of === 12 ? 'month' : 'week'}${n === 1 ? '' : 's'}`;

function tax(i: SlipIn, s: Slip): Step[] {
  const code = readCode(i.code)!, t = s.tax, p = taxPeriod(i.pays, i.frequency), one = i.frequency === 'month' ? 1 : FREQUENCIES[i.frequency].weeks, named = `Code ${code.text}`;
  if (code.kind === 'none') return some([t.tax && { label: 'Tax taken earlier in the tax year', amount: t.tax }, { label: t.tax ? 'Income Tax given back' : 'Income Tax', amount: t.tax, note: `Code NT means that no tax is taken${t.tax ? ', so what was taken earlier goes back to them' : ''}.`, total: true }]);
  const benefit = sum(i.lines, (l) => (l.kind === 'benefit' ? l.amount : 0)), free = i.lines.filter((l) => LINES[l.kind].cash && !LINES[l.kind].tax && l.kind !== 'deduct' && l.amount), untaxed = sum(free, (l) => l.amount), early = i.scheme?.relief === 'net' ? s.pension?.employee ?? 0 : 0, part = s.taxable - (s.gross + benefit - untaxed - early);
  const span = i.weeks ? lengthOf(i.weeks, 52) : lengthOf(t.cumulative ? p.number : one * i.covers, p.of), out: Step[] = [{ label: 'Taxable pay', amount: s.taxable, items: s.taxable === s.gross && !benefit && !untaxed ? undefined : some([{ text: 'Pay before deductions', amount: s.gross }, benefit && { text: 'Benefits taxed with it', amount: benefit }, untaxed && { text: `Not taxed: ${listed([...new Set(free.map((l) => l.name))])}`, amount: -untaxed }, early && { text: 'Pension, taken before tax', amount: -early }, part && { text: 'The part of the compensation above £30,000', amount: part }]) }];
  if (t.cumulative && i.before.taxable) out.push({ label: 'Taxable pay earlier in the tax year', amount: i.before.taxable });
  if (code.kind === 'K') out.push({ label: 'Added by their tax code', amount: -t.free, note: `${named}, for ${span}.` });
  else if (t.free) out.push({ label: 'Tax-free', amount: -t.free, note: `${named}, for ${span}${t.cumulative ? ' of the tax year' : ', without counting what came before'}.` });
  const flat = code.kind === 'flat', none = `${named} ${flat ? `taxes all of it at ${rate(t.bands[0]?.rate ?? 0)}` : 'gives no tax-free amount'}.`;
  out.push({ label: t.cumulative ? 'Taxed so far this tax year' : 'Taxed', amount: t.taxable, note: `${!t.free ? `${none} ` : ''}Pence are left out.` });
  out.push({ label: 'Tax on that', amount: t.due, items: t.bands.length && t.taxable ? t.bands.map((b) => ({ text: `${money(b.amount)} at ${rate(b.rate)}`, amount: b.tax })) : undefined });
  if (t.cumulative && i.before.tax) out.push({ label: 'Tax taken earlier in the tax year', amount: -i.before.tax });
  out.push({ label: t.tax < 0 ? 'Income Tax given back' : 'Income Tax', amount: t.tax, total: true, note: t.limited ? 'Held at half their pay, the most that can be taken at once. The rest comes out of later pay.' : undefined });
  return out;
}

function ni(i: SlipIn, s: Slip): Step[] {
  const w = i.with, yearly = !!i.director && (i.director.way === 'yearly' || i.director.last), says = `Letter ${i.letter}: ${LETTERS[i.letter].charAt(0).toLowerCase()}${LETTERS[i.letter].slice(1)}.`;
  if (i.letter === 'X') return [{ label: 'National Insurance', amount: 0, note: 'None is due for them on this pay.', total: true }];
  const l: Limits = yearly ? partYear(i.y, i.director!.weeks) : s.limits, spared = i.lines.filter((x) => LINES[x.kind].cash && !LINES[x.kind].ni && x.kind !== 'deduct' && x.amount), out: Step[] = [];
  out.push({ label: 'Pay that counts for National Insurance', amount: s.niable, note: says, items: spared.length ? [{ text: 'Pay before deductions', amount: s.gross }, { text: `Doesn't count: ${listed([...new Set(spared.map((x) => x.name))])}`, amount: s.niable - s.gross }] : undefined });
  const mine = i.before.ni.find((x) => x.letter === i.letter), others = yearly ? sum(i.before.ni.filter((x) => x.letter !== i.letter), (x) => x.earned) : 0, before = yearly ? others + (mine?.earned ?? 0) : w?.niable ?? 0, had = yearly ? mine : w?.nic;
  if (before) out.push({ label: yearly ? 'The same earlier in the tax year' : 'Other pay for the same week or month', amount: before });
  // What earlier letters used up is taken off, so each letter's own part is all that is shown.
  const all = nicParts(i.y, i.letter, before + s.niable, l), used = nicParts(i.y, i.letter, others, l);
  const why = yearly ? `Directors pay on the whole tax year so far${i.director!.weeks < 52 ? `, from when they were appointed, so these are the limits for ${lengthOf(i.director!.weeks, 52)}` : ''}.` : i.weeks ? `They are paid once, so these are the limits for ${overText(i.span!)}${i.span === 7 ? ', the least that can be used' : ', which is how long the work took'}.` : i.span ? 'A one-off payment after leaving counts as a week\'s pay, so these are a week\'s limits.' : undefined;
  for (const [k, label] of [['employee', 'National Insurance'], ['employer', 'Employer National Insurance']] as const) {
    const none = !all[k].some((x) => x.rate), start = none ? 0 : k === 'employee' ? l.pt : all.from, taken = had?.[k] ?? 0, items = all[k].map((x, n) => ({ text: `${money(x.amount - used[k][n].amount)} at ${rate(x.rate)}`, amount: x.ni - used[k][n].ni, on: x.amount - used[k][n].amount })).filter((x) => x.on > 0).map(({ text, amount }) => ({ text, amount }));
    if (before + s.niable > 0 && start > 0) items.unshift({ text: `Nothing on the first ${money(Math.min(start, before + s.niable))}`, amount: 0 });
    if (taken) items.push({ text: yearly ? 'Taken earlier in the tax year' : 'Taken with the other pay', amount: -taken });
    out.push({ label, amount: s.ni[k], items: items.length ? items : undefined, total: k === 'employee', note: k === 'employee' ? (none ? 'None is due from people over State Pension age.' : why) : 'Paid by the employer, not taken from their pay.' });
  }
  return out;
}

function pension(i: SlipIn, s: Slip, why: string): Step[] {
  const c = s.pension, k = i.scheme;
  if (!c || !k) return [{ label: 'Pension', amount: 0, note: why }];
  if (i.refund) return some([{ label: 'Given back to them', amount: c.employee - s.given, note: 'They opted out in time, so everything they paid goes back to them.' }, i.refund.employer && { label: 'Your contributions that come back', amount: -i.refund.employer }]);
  const [, lower, upper] = i.y.pension.period[i.frequency], theirs = c.employee + s.given, ours = c.employer - s.given, whole = k.relief === 'relief' ? Math.round((c.on * k.employee) / 10_000) : theirs, together = i.with ? ' What was paid with their other pay for the same week or month has been taken off.' : '';
  return [
    { label: k.on === 'band' ? `Pay between ${money(lower * i.covers)} and ${money(upper * i.covers)}` : PENSION_ON[k.on], amount: c.on, note: i.with ? 'With their other pay for the same week or month.' : undefined },
    { label: `Their ${rate(k.employee)}`, amount: theirs, note: `${k.relief === 'relief' ? `${rate(k.employee)} is ${money(whole)}. They pay 80% of it, and the provider claims the rest from HMRC as tax relief.` : k.relief === 'net' ? 'It comes off before tax is worked out.' : 'They give this up from their salary, so no tax or National Insurance is due on it.'}${together}` },
    { label: `Your ${rate(k.employer)}`, amount: ours, note: `Paid by the employer, not taken from their pay.${i.usual ? ' It is worked out on what they are usually paid, because they are on paid family leave.' : ''}${together}` },
  ];
}

function loans(i: SlipIn, s: Slip): Step[] {
  const over = (year: number) => money(loanFree(year, i.span ? { days: i.span } : i.frequency, i.covers)), held = s.taken.some((t) => t.amount > 0), more = `${i.with ? ' It counts their other pay for the same week or month, and what was taken with that has come off.' : ''}${held ? ' Orders that come first can make it less.' : ''}`;
  return some([i.plan && { label: `Student loan, plan ${i.plan}`, amount: s.student, note: `${rate(i.y.loanRate)} of what they earn above ${over(i.y.loan[i.plan])}, in whole pounds.${more}` }, i.postgrad && { label: 'Postgraduate loan', amount: s.postgrad, note: `${rate(i.y.postgradRate)} of what they earn above ${over(i.y.postgrad)}, in whole pounds.${more}` }]);
}

function orders(s: Slip, names: Names['orders']): Step[] {
  return [{ label: 'Pay that orders are taken from', amount: s.attachable, note: 'Some family pay and repaid expenses don\'t count, and tax and National Insurance come off first.' }, ...s.taken.map((t): Step => {
    const o = names.get(t.id), k = o && ORDERS[o.kind];
    return { label: o?.payee ?? 'An order', amount: t.amount + t.fee, note: `${k ? `${k.name}. ` : ''}${k?.fixed ? `It asks for ${money(t.asked)}` : `The official table gives ${money(t.asked)}`}${t.protect ? `, and they have to be left with ${money(t.protect)}` : ''}.${t.fee ? ` ${money(t.fee)} of this is for your costs.` : ''}${t.behind ? ` ${money(t.behind)} is carried to their next pay.` : ''}` };
  })];
}

export function explain(i: SlipIn, s: Slip, names: Names): Working[] {
  return some([{ title: 'Income Tax', steps: tax(i, s) }, { title: 'National Insurance', steps: ni(i, s) }, { title: 'Pension', steps: pension(i, s, names.noPension) }, (i.plan || i.postgrad) && { title: 'Student loans', steps: loans(i, s) }, s.taken.length && { title: 'Orders', steps: orders(s, names.orders) }]);
}
