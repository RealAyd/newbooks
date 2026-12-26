import { Ctx, UserError, allowed, asSystem, inTx, need } from '../context';
import { audit, automated, finishTasks, maybe, one, raiseTask } from '../core';
import { type Answer, Outside, reach } from '../connect/reach';
import { type Link, begin, call, linkTo, saveOnLink } from '../connect/links';
import { isTest, placeOf, service } from '../connect/services';
import type { VatReturn } from './tax';
import { addDays, addMonths, Day, daysBetween, moment, showDate } from '@/lib/dates';
import { money, sum } from '@/lib/money';

/** What HMRC says about an organisation's VAT, as it was when it was last asked. The period key is only ever for HMRC, never for a person. */
export interface Period { start: Day; end: Day; due: Day; status: 'O' | 'F'; key: string; received: Day | null }
export interface AtHmrc { periods: Period[]; owed: { from: Day | null; to: Day | null; what: string; amount: number; left: number; due: Day | null }[]; paid: { amount: number; on: Day | null }[]; at: string; /** The organisation's own day when it was asked. */ day: Day }
export interface Filing { id: string; kind: string; entity_id: string; title: string; status: 'sending' | 'unknown' | 'waiting' | 'accepted' | 'refused'; practice: boolean; test: boolean; body: string; reference: string | null; receipt: string | null; answer: Record<string, any>; problem: string | null; sent_at: string; answered_at: string | null; by: string | null }
/** HMRC's words, which have to be shown and agreed to before a return is sent. */
export const DECLARATION = 'When you submit this VAT information you are making a legal declaration that the information is true and complete. A false declaration can result in prosecution.';
export const FOR_CLIENT = 'I confirm that my client has received a copy of the information contained in this return and approved the information as being correct and complete to the best of their knowledge and belief.';

export const vrnOf = (o: Pick<Ctx['org'], 'vat_number'>): string => (o.vat_number ?? '').replace(/\D/g, '');
export const vatLink = (ctx: Ctx): Promise<Link | null> => linkTo(ctx, 'hmrc_vat', vrnOf(ctx.org));
export const atHmrc = (l: Link | null): AtHmrc | null => l?.settings.vat ?? null;
export const FILING = 'select f.*, u.name as by from filings f left join users u on u.id = f.sent_by';
/** The latest attempt at sending each return, by return. */
export async function vatFilings(ctx: Ctx): Promise<Map<string, Filing>> {
  need(ctx, 'tax.view');
  return new Map((await ctx.db.q<Filing>(`${FILING} where f.org_id = $1 and f.kind = 'vat' order by f.sent_at, f.id`, [ctx.org.id])).map((f) => [f.entity_id, f]));
}

export async function connectVat(ctx: Ctx): Promise<string> {
  if (vrnOf(ctx.org).length !== 9) throw new UserError(ctx.org.vat_number ? 'A VAT number has nine digits. Correct yours in Settings first.' : 'Add your VAT number in Settings first.');
  return begin(ctx, 'hmrc_vat', { account: vrnOf(ctx.org), name: `HMRC for VAT ${ctx.org.vat_number}`, back: '/tax/vat' });
}

const SAYS: Record<string, string> = {
  CLIENT_OR_AGENT_NOT_AUTHORISED: 'HMRC doesn\'t let this Government Gateway account see that VAT number. Check that the business is signed up for Making Tax Digital for VAT, and connect again with the right account.',
  VRN_INVALID: 'HMRC doesn\'t recognise the VAT number in Settings.', RULE_INSOLVENT_TRADER: 'HMRC has this business down as insolvent, so its return has to go to HMRC another way.',
  TAX_PERIOD_NOT_ENDED: 'HMRC says that period hasn\'t ended yet.', PERIOD_KEY_INVALID: 'HMRC isn\'t expecting a return for those dates.', NOT_FINALISED: 'HMRC needs you to confirm that the return is complete.',
  MESSAGE_THROTTLED_OUT: 'HMRC is busy. Try again in a minute.', SCHEDULED_MAINTENANCE: 'HMRC\'s service is closed for maintenance. Try again later.', GATEWAY_TIMEOUT: 'HMRC didn\'t answer in time. Try again in a few minutes.', SERVER_ERROR: 'HMRC\'s service isn\'t working just now. Try again later.', INTERNAL_SERVER_ERROR: 'HMRC\'s service isn\'t working just now. Try again later.',
};
/** What HMRC said, in words. Its own message is kept with it when NewBooks doesn't know the code. */
export function hmrcSays(r: Answer): string {
  const b = r.body ?? {}, first = b.errors?.[0];
  return SAYS[b.code] ?? (first ? `HMRC refused ${first.path?.replace('/', '') ?? 'it'}: ${first.message}.` : b.message ? `HMRC said: ${String(b.message).replace(/\.$/, '')}.` : `HMRC answered with error ${r.status}.`);
}
const ACCEPT = { accept: 'application/vnd.hmrc.1.0+json' };
const p = (n: unknown): number => Math.round(Number(n ?? 0) * 100);

/** HMRC's own opinion of what it is told about a device. Whoever runs NewBooks has to be told that all is well before HMRC takes real returns, and only its test service gives one. */
export async function checkHeaders(ctx: Ctx, headers: Record<string, string>): Promise<{ fine: boolean; said: string[] }> {
  need(ctx, 'tax.file');
  if (!isTest('hmrc_vat')) throw new UserError('HMRC only checks this on its test service.');
  const at = placeOf('hmrc_vat', false), k = await reach(ctx, 'hmrc_vat', { what: 'keys for this connection', url: at.token!, method: 'POST', practice: false, form: { grant_type: 'client_credentials', client_id: process.env.HMRC_CLIENT_ID ?? '', client_secret: process.env.HMRC_CLIENT_SECRET ?? '' } });
  if (!k.ok || !k.body?.access_token) throw new Outside('HMRC didn\'t accept HMRC_CLIENT_ID and HMRC_CLIENT_SECRET. Check them against the application on its Developer Hub.', k.status);
  const r = await reach(ctx, 'hmrc_vat', { what: 'a check of what HMRC is told about devices', url: `${at.api}/test/fraud-prevention-headers/validate`, practice: false, headers: { ...headers, ...ACCEPT, authorization: `Bearer ${k.body.access_token}` } });
  if (!r.ok) throw new Outside(hmrcSays(r), r.status, r.body?.code ?? null);
  return { fine: r.body?.code === 'VALID_HEADERS', said: [...(r.body?.errors ?? []), ...(r.body?.warnings ?? [])].map((x: { headers?: string[]; message?: string }) => `${(x.headers ?? []).join(', ')}: ${x.message ?? ''}`) };
}
/** Asks HMRC for the periods it expects returns for, what is owed and what has been paid, over the last year. */
export async function askHmrc(ctx: Ctx, headers: Record<string, string>): Promise<AtHmrc> {
  need(ctx, 'tax.view');
  const l = await vatLink(ctx); if (!l) throw new UserError('Connect to HMRC first.');
  const get = async (what: string, words: string, q: Record<string, string>, list: string): Promise<any[]> => {
    const r = await call(ctx, l.id, { what: words, none: 'NOT_FOUND', path: `/organisations/vat/${l.account}/${what}?${new URLSearchParams(q)}`, headers: { ...headers, ...ACCEPT } });
    if (r.status === 404 && r.body?.code === 'NOT_FOUND') return [];
    if (!r.ok) throw new Outside(hmrcSays(r), r.status, r.body?.code ?? null);
    return r.body?.[list] ?? [];
  };
  const year = { from: addDays(ctx.today, -364), to: ctx.today }, period = (o: any): Period => ({ start: o.start, end: o.end, due: o.due, status: o.status, key: o.periodKey, received: o.received ?? null });
  const open = await get('obligations', 'VAT returns that are due', { status: 'O' }, 'obligations'), done = await get('obligations', 'VAT returns HMRC has had', { ...year, status: 'F' }, 'obligations');
  const owed = await get('liabilities', 'VAT owed', year, 'liabilities'), paid = await get('payments', 'VAT paid', year, 'payments');
  const out: AtHmrc = {
    periods: [...done, ...open].map(period).sort((a, b) => (a.end < b.end ? -1 : 1)), at: (await ctx.db.q<{ at: string }>('select nb_now() as at'))[0].at, day: ctx.today,
    owed: owed.map((o) => ({ from: o.taxPeriod?.from ?? null, to: o.taxPeriod?.to ?? null, what: o.type, amount: p(o.originalAmount), left: p(o.outstandingAmount), due: o.due ?? null })),
    paid: paid.map((x) => ({ amount: p(x.amount), on: x.received ?? null })),
  };
  await saveOnLink(ctx, l.id, { vat: out });
  return out;
}

/** The nine boxes as HMRC takes them. Boxes 6 to 9 are in pounds, with the pence left off. */
export function vatBody(key: string, b: Pick<VatReturn, 'box1' | 'box2' | 'box3' | 'box4' | 'box5' | 'box6' | 'box7' | 'box8' | 'box9'>): Record<string, unknown> {
  const pounds = (n: number) => Math.trunc(n / 100) + 0;
  return {
    periodKey: key, vatDueSales: b.box1 / 100, vatDueAcquisitions: b.box2 / 100, totalVatDue: b.box3 / 100, vatReclaimedCurrPeriod: b.box4 / 100, netVatDue: Math.abs(b.box5) / 100,
    totalValueSalesExVAT: pounds(b.box6), totalValuePurchasesExVAT: pounds(b.box7), totalValueGoodsSuppliedExVAT: pounds(b.box8), totalAcquisitionsExVAT: pounds(b.box9), finalised: true,
  };
}
interface Done { id: string; start_date: Day; end_date: Day; boxes: VatReturn & { claim?: boolean } }
const spoken = (r: Pick<Done, 'start_date' | 'end_date'>) => `${showDate(r.start_date)} to ${showDate(r.end_date)}`;

/** Sends a finalised return to HMRC. It goes once: if no answer comes back, HMRC is asked whether it arrived before anything else happens. */
export async function fileVat(ctx: Ctx, returnId: string, o: { headers: Record<string, string>; confirmed: boolean }): Promise<Filing> {
  need(ctx, 'tax.file');
  if (!o.confirmed) throw new UserError('Confirm the declaration before sending. HMRC requires it.');
  const r = await one<Done>(ctx, 'select id, start_date, end_date, boxes from vat_returns where org_id = $1 and id = $2', [ctx.org.id, returnId], 'That return was not found.');
  if (r.boxes.claim) throw new UserError('A claim goes to HMRC on form VAT126, not through Making Tax Digital.');
  const l = await vatLink(ctx); if (!l) throw new UserError('Connect to HMRC first.');
  const find = (a: AtHmrc | null) => a?.periods.find((x) => x.start === r.start_date && x.end === r.end_date), before = (await vatFilings(ctx)).get(r.id);
  if (before && before.status !== 'refused') throw new UserError(before.status === 'accepted' ? 'HMRC already has this return.' : 'This return has been sent, and its answer isn\'t known yet.');
  const now = await askHmrc(ctx, o.headers), period = find(now), next = now.periods.filter((x) => x.status === 'O');
  if (!period) throw new UserError(`HMRC isn't expecting a return for ${spoken(r)}. ${next.length ? `It is waiting for ${next.map((x) => `${showDate(x.start)} to ${showDate(x.end)}`).join(', and ')}.` : 'It isn\'t waiting for any.'}`);
  if (period.status === 'F') throw new UserError(`HMRC already has a return for ${spoken(r)}${period.received ? `, received on ${showDate(period.received)}` : ''}. It wasn't sent from here.`);
  const body = vatBody(period.key, r.boxes), id = await inTx(ctx, async (c) => {
    // Two people pressing the button together: the second is told, and nothing goes twice.
    if (await maybe(c, "select 1 from filings where org_id = $1 and kind = 'vat' and entity_id = $2 and status <> 'refused'", [c.org.id, r.id])) throw new UserError('This return has already been sent.');
    const [f] = await c.db.q("insert into filings (org_id, kind, entity_id, title, practice, test, body, sent_by) values ($1,'vat',$2,$3,$4,$5,$6,$7) returning id", [c.org.id, r.id, `VAT return for ${spoken(r)}`, l.practice, !l.practice && isTest('hmrc_vat'), JSON.stringify(body), c.userId]);
    await audit(c, 'vat_return', r.id, 'sent', `VAT return for ${spoken(r)} sent to HMRC${l.practice ? ' (the practice copy)' : ''}`, { filing: f.id });
    return f.id as string;
  });
  let a: Answer;
  try { a = await call(ctx, l.id, { what: 'sending a VAT return', path: `/organisations/vat/${l.account}/returns`, method: 'POST', headers: { ...o.headers, ...ACCEPT }, json: body, seconds: 60 }); }
  catch (e) {
    const lost = e instanceof Outside && e.unknown;
    await settle(ctx, id, { status: lost ? 'unknown' : 'refused', problem: e instanceof UserError ? e.message : 'It couldn\'t be sent.' });
    if (!lost) throw e;
    // It is often there already. If not, it stays open until HMRC has been asked again later.
    await learn(ctx, id, l, body, o.headers, 'leave').catch(() => {});
    return filing(ctx, id);
  }
  if (a.status === 201) await settle(ctx, id, { status: 'accepted', reference: a.body?.formBundleNumber, receipt: a.headers.get('receipt-id'), answer: { ...a.body, at: a.headers.get('receipt-timestamp') } });
  // HMRC may have had it from an attempt whose answer was lost, so look at what it holds before saying anything.
  else if (a.body?.code === 'DUPLICATE_SUBMISSION') await learn(ctx, id, l, body, o.headers, 'had');
  else if (a.status >= 500 && a.body?.code !== 'SCHEDULED_MAINTENANCE') await settle(ctx, id, { status: 'unknown', problem: hmrcSays(a) });
  else await settle(ctx, id, { status: 'refused', problem: hmrcSays(a), answer: a.body ?? {} });
  const f = await filing(ctx, id);
  if (f.status === 'accepted') await askHmrc(ctx, o.headers).catch(() => {});
  return f;
}
export const filing = (ctx: Ctx, id: string): Promise<Filing> => one<Filing>(ctx, `${FILING} where f.org_id = $1 and f.id = $2`, [ctx.org.id, id], 'That was not found.');

async function settle(ctx: Ctx, id: string, s: { status: 'accepted' | 'refused' | 'unknown'; reference?: string; receipt?: string | null; answer?: object; problem?: string }): Promise<void> {
  await inTx(ctx, async (c) => {
    const [f] = await c.db.q<Filing>(`update filings set status = $3::text, reference = coalesce($4, reference), receipt = coalesce($5, receipt), answer = $6, problem = $7, answered_at = case when $3::text in ('accepted','refused') then nb_now() end where org_id = $1 and id = $2 and status in ('sending','unknown') returning *`,
      [c.org.id, id, s.status, s.reference ?? null, s.receipt ?? null, JSON.stringify(s.answer ?? {}), s.problem ?? null]);
    if (!f) return;
    if (s.status === 'accepted') { await finishTasks(c, 'file_vat', f.entity_id); await automated(c, 'vat_filed', 'vat_return', f.entity_id); await audit(c, 'vat_return', f.entity_id, 'accepted', `HMRC accepted the ${f.title}${s.receipt ? `, receipt ${s.receipt}` : ''}`, { filing: id }); }
    else await audit(c, 'vat_return', f.entity_id, s.status === 'refused' ? 'refused' : 'unanswered', s.status === 'refused' ? `HMRC refused the ${f.title}: ${s.problem}` : `No answer came back for the ${f.title}, so HMRC has to be asked`, { filing: id });
  });
}
/** Compares what HMRC holds for a period with what was sent. HMRC can take until the next working morning to show a return, so not seeing one proves nothing straight away. */
async function learn(ctx: Ctx, id: string, l: Link, body: Record<string, unknown>, headers: Record<string, string>, unseen: 'leave' | 'had' | 'again'): Promise<void> {
  const r = await call(ctx, l.id, { what: 'whether a VAT return arrived', path: `/organisations/vat/${l.account}/returns/${encodeURIComponent(String(body.periodKey))}`, headers: { ...headers, ...ACCEPT } });
  if (r.status === 404) return unseen === 'leave' ? undefined : settle(ctx, id, unseen === 'had' ? { status: 'unknown', problem: 'HMRC says it already has a return for this period, but doesn\'t show it yet. Ask again tomorrow.' } : { status: 'refused', problem: 'HMRC has no return for this period, so it can be sent again. If the first one turns up after all, HMRC refuses the second.' });
  if (!r.ok) throw new Outside(hmrcSays(r), r.status, r.body?.code ?? null);
  const same = Object.entries(body).every(([k, v]) => k === 'finalised' || String(r.body[k]) === String(v));
  await settle(ctx, id, same ? { status: 'accepted', answer: { asked: true } } : { status: 'refused', problem: 'HMRC already has a return for this period, with different figures. It wasn\'t sent from here. Correct the difference on your next return.', answer: r.body });
}
/** Finds out what became of a return whose answer never came back. */
export async function askAfter(ctx: Ctx, returnId: string, headers: Record<string, string>): Promise<Filing> {
  need(ctx, 'tax.file');
  const f = (await vatFilings(ctx)).get(returnId), l = await vatLink(ctx);
  if (!f || !['sending', 'unknown'].includes(f.status)) throw new UserError('HMRC has already answered about this one.');
  if (!l) throw new UserError('Connect to HMRC first.');
  const fresh = moment().getTime() - new Date(f.sent_at).getTime() < 600_000 && !l.practice;
  await learn(ctx, f.id, l, JSON.parse(f.body), headers, fresh ? 'leave' : 'again');
  await askHmrc(ctx, headers).catch(() => {});
  return filing(ctx, f.id);
}

/** When the return for a period has to be in: HMRC's own date once it has been asked, or the usual one month and seven days. */
export const dueOf = (a: AtHmrc | null, end: Day): Day => a?.periods.find((x) => x.end === end)?.due ?? addDays(addMonths(addDays(end, 1), 1), 6);
/** Keeps a task open for each return that has to be finished or sent, and for one that HMRC hasn't answered about. */
export async function remindVat(c: Ctx, next: { start: Day; end: Day } | null): Promise<void> {
  const l = await vatLink(c), a = atHmrc(l), sent = await vatFilings(asSystem(c));
  if (next && next.end < c.today && c.org.vat_number && a?.periods.find((x) => x.end === next.end)?.status !== 'F') await raiseTask(c, { kind: 'finish_vat', title: `Finalise the VAT return to ${showDate(next.end)}`, detail: `HMRC needs the return and any payment by ${showDate(dueOf(a, next.end))}. A late return adds a penalty point, and enough of them bring a £200 fine.`, entity: 'organisation', entityId: c.org.id, role: 'management_accountant', due: dueOf(a, next.end), high: daysBetween(c.today, dueOf(a, next.end)) <= 7 });
  else await finishTasks(c, 'finish_vat', c.org.id);
  if (l?.status !== 'on') return;
  for (const r of await c.db.q<Done>("select id, start_date, end_date, boxes from vat_returns where org_id = $1 and finalised_at > nb_now() - interval '120 days' order by end_date", [c.org.id])) {
    const f = sent.get(r.id), open = a?.periods.find((x) => x.start === r.start_date && x.end === r.end_date)?.status === 'O';
    if (r.boxes.claim || f?.status === 'accepted' || (!f && !open)) { await finishTasks(c, 'file_vat', r.id); continue; }
    await raiseTask(c, { kind: 'file_vat', title: f && f.status !== 'refused' ? `Find out whether HMRC has the VAT return to ${showDate(r.end_date)}` : `Send the VAT return to ${showDate(r.end_date)} to HMRC`, detail: f?.problem ?? `It is finalised. HMRC needs it by ${showDate(dueOf(a, r.end_date))}.`, entity: 'vat_return', entityId: r.id, role: 'finance_manager', due: dueOf(a, r.end_date), high: !!f });
  }
}
export const owedNow = (a: AtHmrc | null): number => sum(a?.owed ?? [], (o) => o.left);
export const serviceOf = service('hmrc_vat');
export const maySend = (ctx: Ctx): boolean => allowed(ctx, 'tax.file');
export const saidBy = (f: Filing): string => (f.answer.paymentIndicator === 'DD' ? 'HMRC will collect it by Direct Debit.' : f.answer.paymentIndicator === 'BANK' ? 'HMRC will pay it into your bank account.' : f.answer.chargeRefNumber ? `Pay it to HMRC yourself, by the date it is due. ${money(p(JSON.parse(f.body).netVatDue))} is owed.` : '');
