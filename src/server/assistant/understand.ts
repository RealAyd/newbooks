import { Ctx, UserError, allowed } from '../context';
import { findRecords } from '../domain/auditing';
import { similarity, suggestAccount, tokens } from '../domain/coding';
import { yearOf } from '../domain/ledger';
import { readable } from '../reports';
import { lastMonth } from '../reports/variance';
import { mentioned } from './find';
import { ReportAsk, auditEvidence, customerPosition, follow, invoices, look, managementPack, report, supplierPosition, trace } from './tools';
import type { Found } from './types';
import { Day, addDays, addMonths, endOfMonth, showDate, showMonth, startOfMonth } from '@/lib/dates';
import { money } from '@/lib/money';

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
export interface Span { from: Day; to: Day; /** Said to the reader when the dates had to be worked out. */ note?: string }

/** The dates a question means. "Whole" asks for finished months, for comparisons that half a month would spoil. */
export function when(ctx: Ctx, question: string, whole = false): Span | null {
  const t = question.toLowerCase(), now = ctx.today, y = yearOf(ctx, now), done = lastMonth(ctx);
  const month = (name: string, year?: string): Day => { const m = MONTHS.indexOf(name.slice(0, 3)) + 1, at = (n: number) => `${n}-${String(m).padStart(2, '0')}-01`; return year ? at(+year) : at(+now.slice(0, 4)) > now ? at(+now.slice(0, 4) - 1) : at(+now.slice(0, 4)); };
  const days = [...t.matchAll(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?(?: of)? ${MONTH}\\b(?:,? (\\d{4}))?`, 'g'))].map((m) => ({ d: addDays(month(m[2], m[3]), +m[1] - 1), given: !!m[3], text: m }));
  if (days.length >= 2) {
    const [a, b] = days;
    // "1 April to 30 June 2026": the year at the end belongs to both.
    const from = !a.given && b.given ? `${b.d.slice(0, 4)}${a.d.slice(4)}` : a.d;
    return from <= b.d ? { from, to: b.d } : { from: b.d, to: from };
  }
  if (days.length === 1 && /\bsince\b/.test(t)) return { from: days[0].d, to: now };
  const fy = /\b(20\d\d)\s?[/-]\s?(\d\d)\b/.exec(t);
  if (fy && +fy[2] === (+fy[1] + 1) % 100) { const s = yearOf(ctx, addDays(`${fy[1]}-${y.start.slice(5)}`, 1)); return { from: s.start, to: s.end < now ? s.end : now }; }
  const named = [...t.matchAll(new RegExp(`\\b${MONTH}\\b(?:,? (20\\d\\d))?`, 'g'))].filter((m) => m[1] !== 'may' || /\b(in|since|for|during|last|to|from|and) may\b|\bmay 20\d\d\b/.test(t));
  if (named.length) {
    const a = month(named[0][1], named[0][2] ?? named[1]?.[2]);
    if (/\bsince\b/.test(t)) return { from: a, to: whole ? done.to : now };
    if (named[1]) { const b = endOfMonth(month(named[1][1], named[1][2])); return a <= b ? { from: a, to: b } : { from: startOfMonth(b), to: endOfMonth(a) }; }
    const end = endOfMonth(a);
    return end < now ? { from: a, to: end } : { from: a, to: now, note: `${showMonth(a)} hasn't finished yet, so this covers it up to ${showDate(now)}.` };
  }
  if (/\b(last|previous|prior) (financial )?year\b/.test(t)) { const s = yearOf(ctx, addDays(y.start, -1)); return { from: s.start, to: s.end, note: `"Last year" is taken as the financial year ${s.label}, ${showDate(s.start)} to ${showDate(s.end)}.` }; }
  if (/\b(this|current) (financial )?year\b|\byear to date\b|\bso far\b|\bytd\b/.test(t)) return { from: y.start, to: whole ? (done.to > y.start ? done.to : now) : now };
  if (/\b(last|past) (12|twelve) months\b/.test(t)) return { from: addMonths(done.from, -11), to: done.to };
  if (/\blast quarter\b/.test(t)) return { from: addMonths(done.from, -2), to: done.to, note: `"Last quarter" is taken as the three months to ${showDate(done.to)}.` };
  if (/\blast month\b/.test(t)) return done;
  if (/\bthis month\b|\bthe month\b/.test(t)) {
    if (endOfMonth(now) === now) return { from: startOfMonth(now), to: now };
    return whole ? { ...done, note: `${showMonth(now)} hasn't finished, so this looks at ${showMonth(done.from)}, the latest whole month.` } : { from: startOfMonth(now), to: now };
  }
  const only = /\b(?:in|for|during) (20\d\d)\b/.exec(t);
  if (only) return { from: `${only[1]}-01-01`, to: `${only[1]}-12-31` < now ? `${only[1]}-12-31` : now };
  return null;
}

/** Questions that a report answers directly. The first match wins, so the more particular ones come first. */
const TOPICS: [RegExp, string][] = [
  [/corporation tax|\bct (bill|charge|liability|estimate)\b|tax (bill|liability|charge|computation)/, 'corporation-tax'],
  [/vat.*(transaction|detail|make up)|what makes up.*vat/, 'vat-transactions'], [/\bvat\b/, 'vat-return'],
  [/(contract|agreement|renewal).*(reconsider|review|cancel|renegotiat|worth|save|before|look at)|(reconsider|review|cancel|renegotiat).*(contract|agreement|renewal)|notice period|notice date/, 'contracts-to-reconsider'],
  [/licen[cs]e/, 'unused-licences'], [/contract|agreement|renewal/, 'contract-register'],
  [/(pric|cost|charg)\w*.*(increas|gone up|go up|risen|rise|raised|higher|chang|more)|(increas|rais|put up)\w*.*(pric|charg)/, 'price-changes'],
  [/(invoice|bill|payment|paid|outstanding).*(grn|goods received|receipt|deliver|received|confirm)|(grn|goods received|deliver|confirm).*(invoice|bill|holding|held|outstanding)/, 'waiting-for-receipt'],
  [/(grn|goods received|deliver|receipt).*(outstanding|waiting|missing|overdue|late|not)|(outstanding|waiting|missing|overdue|late).*(grn|goods received|deliver|receipt)/, 'receipts-outstanding'],
  [/received (but|and) not (yet )?invoiced|\bgrni\b/, 'grni'], [/duplicate|paid twice|billed twice/, 'possible-duplicates'],
  [/(invoice|bill).*(hold|held|stuck|blocked|waiting|approv)|(hold|held|stuck|blocked).*(invoice|bill)/, 'invoices-on-hold'],
  [/\bquot(e|es|ation|ations)\b.*(waiting|missing|still|need)|(waiting|missing|still|need).*\bquot(e|es|ation|ations)\b/, 'requests-waiting'], [/\bquot(e|es|ation|ations)\b/, 'quotes'],
  [/(request|requisition).*(waiting|approv|pending|outstanding)|waiting for (my |an? )?approval/, 'requests-waiting'], [/(open|outstanding).*(order|po)s?\b|\border.*(open|outstanding)/, 'open-orders'],
  [/disput/, 'disputed-sales'], [/(owe|owes|owed|owing).*\b(us|we)\b.*|debtor|receivable|overdue (customer|sales|invoice)|late (customer|payer)|who (hasn't|has not) paid/, 'aged-debtors'],
  [/(we|do we) owe|creditor|payable|owed to supplier/, 'aged-creditors'], [/chas/, 'chasing'], [/how (long|quickly|fast).*(customer|pay)/, 'customer-payment-days'],
  [/where.*(cash|money).*(go|gone|went)|why.*(cash|bank).*(profit|lower|down|fall|fell)/, 'cash-movement'], [/cash|run out of money|bank balance|liquidity/, 'cash-forecast'], [/unmatched|unreconciled/, 'unmatched-bank'],
  [/(left|remain|available|headroom).*(budget|spend)|budget.*(left|remain|available)/, 'budget-position'], [/transfer|vir(e|ement)/, 'budget-transfers'],
  [/year[- ]?end|full[- ]year|outlook|heading for|rest of the year/, 'year-end-outlook'], [/restricted|\bfunds?\b|\bgrants?\b/, 'fund-statement'], [/bursar/, 'bursaries'],
  [/trial balance/, 'trial-balance'], [/balance sheet|net assets/, 'balance-sheet'], [/by month|each month|month by month/, 'profit-by-month'], [/(cost|spend|spent|spending).*department|department.*(cost|spend|spent)/, 'department-costs'],
  [/prepa(y|id)|(paid|received|billed) in advance|deferred (income|revenue)/, 'paid-in-advance'], [/depreciation|fixed asset|asset register|what assets/, 'asset-register'], [/hours|time.*(sav|remov)|automat|work.*(remov|sav)/, 'work-removed'], [/who (can|has).*(access|sign|log|see)|permission/, 'access'],
  [/without (an? )?(order|po)|no (purchase )?order/, 'spend-without-order'], [/(spend|spent|spending|buy|bought).*(supplier|with whom|most)|(biggest|largest|top) supplier/, 'spend-by-supplier'], [/(biggest|largest|top|best) customer|sales by customer/, 'sales-by-customer'],
  [/profit|turnover|revenue|surplus|deficit|\bp ?& ?l\b|income statement|how (did|are) we do/, 'profit-and-loss'],
];

export interface Understood { found: Found[]; /** Things to say before the answer, such as a wrong figure in the question. */ lead: string[]; basis: string[] }

/**
 * Turns a question into the lookups that answer it, using rules alone. Without AI this is the whole assistant.
 * It answers the questions finance teams ask most, and it says so plainly when it doesn't understand one.
 */
export async function understand(ctx: Ctx, question: string): Promise<Understood> {
  const t = question.toLowerCase().replace(/[’‘]/g, '\''), can = new Set(readable(ctx).map((r) => r.id)), basis: string[] = [], lead: string[] = [];
  const dates = (whole = false) => { const w = when(ctx, question, whole); if (w?.note) basis.push(w.note); return w ? { from: w.from, to: w.to } : {}; };
  const one = async (a: ReportAsk): Promise<Understood> => ({ found: [await report(ctx, a)], lead, basis });

  // A reference beats everything. Two companies can use the same one, so a name in the question says whose it is.
  for (const m of question.matchAll(/\b[A-Z]{1,5}[-/ ]?\d[A-Z0-9/-]*\d\b/gi)) if (!/^(in|for|to|of|at|by|since|the|and)\b/i.test(m[0]) && allowed(ctx, 'documents.view')) {
    const hits = await findRecords(ctx, m[0]);
    if (!hits.length) continue;
    const who = hits.length > 1 ? new Set([...(await mentioned(ctx, 'supplier', question)), ...(await mentioned(ctx, 'customer', question))].map((x) => x.name)) : null, its = who ? hits.filter((h) => h.party && who.has(h.party)) : hits;
    return { found: [its.length === 1 ? await follow(ctx, its[0]) : await trace(ctx, { reference: m[0] })], lead, basis };
  }
  if (/audit/.test(t) && /(request|document|evidence|ask|want|need|retriev|answer)/.test(t) && allowed(ctx, 'audit.view')) return { found: [await auditEvidence(ctx)], lead, basis };
  if (/management accounts|board pack|(monthly|management|month[- ]end) (pack|report|accounts|presentation)|presentation|slides|powerpoint/.test(t)) { const w = when(ctx, question, true); return { found: [await managementPack(ctx, { month: w?.from.slice(0, 7) })], lead, basis: [...basis, ...(w?.note ? [w.note] : [])] }; }

  const account = (await mentioned(ctx, 'account', question))[0], supplier = (await mentioned(ctx, 'supplier', question))[0], customer = (await mentioned(ctx, 'customer', question))[0], department = (await mentioned(ctx, 'department', question))[0];
  const dept = department ? { department: department.id } : {};
  if (/\b(find|show|list|get|every|all|which|what)\b/.test(t) && /\b(invoice|bill)s?\b/.test(t) && /\b(relat|about|for|regarding|concerning|connected|on|from|mention)\w*\b/.test(t) && !/budget|hold|held|grn|deliver|receipt|approv|overdue|late|disput|duplicate|without/.test(t)) {
    const about = supplier && similarity(supplier.name, question) >= 0.5 ? supplier.name : account?.name ?? topicOf(question);
    if (about) return { found: [await invoices(ctx, { about, ...dates() })], lead, basis };
  }
  if (/movement|\bmoved?\b|what (makes up|is in|changed)|chang\w* (in|on)|went (up|down)|roll ?forward/.test(t) && account && !/budget/.test(t)) return one({ report: 'account-movement', account: account.id, ...dates(true) });
  if (/movement/.test(t) && !/cash|asset|budget/.test(t)) throw new UserError('Say which account to explain, for example "Explain the movement in accruals".');

  // Money against budget. If the question quotes a figure that isn't right, say so instead of explaining the wrong number.
  if (/budget|overspen|underspen|over[- ]?spent|varianc/.test(t) && !/(left|remain|available|headroom|transfer|vire)/.test(t) && can.has('budget-variance')) {
    const spending = !/profit|\bloss\b|result|surplus|deficit|bottom line|\b(better|worse)\b/.test(t), f = await report(ctx, account && ['5', '6', '7', '8', '4'].includes(account.code[0]) ? { report: 'account-variance', account: account.id, ...dates(true), ...dept } : { report: spending ? 'budget-variance' : 'result-variance', ...dates(true), ...dept });
    const claim = claimed(question), total = f.result!.total!, real = Math.abs(Number(f.title.startsWith('Why one account') ? Number(total.amount) - Number(f.result!.rows[0].cells.amount) : total.diff ?? total.effect));
    if (claim && Math.abs(real - claim) > Math.max(100, claim * 0.02)) lead.push(`The difference is ${money(real)}, not ${money(claim, { round: claim % 100 === 0 })}.`);
    return { found: [f], lead, basis };
  }
  if (supplier && !/pric|contract/.test(t)) return { found: [await supplierPosition(ctx, { supplier: supplier.id }), ...(/account|statement|spen[dt]|bought|history/.test(t) ? [await report(ctx, { report: 'supplier-account', supplier: supplier.id, ...dates() })] : [])], lead, basis };
  if (customer && can.has('customer-account')) return { found: [await customerPosition(ctx, { customer: customer.id }), ...(/account|statement|sales|history|bought/.test(t) ? [await report(ctx, { report: 'customer-account', customer: customer.id, ...dates() })] : [])], lead, basis };
  const fund = can.has('fund-statement') ? (await mentioned(ctx, 'fund', question))[0] : undefined;
  if (fund && /left|remain|unspent|balance|held|hold|spen[dt]|received|fund|grant|premium/.test(t)) {
    const f = await report(ctx, { report: 'fund-statement', ...dates() }), row = f.result!.rows.find((r) => r.cells.name === fund.name)?.cells;
    if (row) lead.push(`${fund.name}: ${money(Number(row.income))} received, ${money(Number(row.spent))} spent and ${money(Number(row.balance))} still held.`);
    return { found: [f], lead, basis };
  }
  // "How much did we spend on training?" People rarely use an account's exact name, so everyday words count too.
  if (/\b(spen[dt]|spending|cost|costs|paid for|how much)\b/.test(t) && !/supplier|department|without|left|remain/.test(t) && can.has('account-variance')) {
    const guess = account ?? (await suggestAccount(ctx, topicOf(question)).then((g) => (g ? { id: g.accountId, code: g.code, name: g.name } : undefined)));
    if (guess && /^[5-8]/.test(guess.code)) { const y = yearOf(ctx, ctx.today), w = dates(true), done = lastMonth(ctx); return one({ report: 'account-variance', account: guess.id, ...(w.from ? w : done.to > y.start ? { from: y.start, to: done.to } : done), ...dept }); }
  }
  for (const [re, id] of TOPICS) if (re.test(t) && can.has(id)) return one({ report: id, ...dates(['profit-and-loss', 'department-costs', 'profit-by-month', 'balance-sheet', 'trial-balance'].includes(id)), ...dept });
  if (/corporation tax/.test(t) && !can.has('corporation-tax')) throw new UserError('The corporation tax estimate is for companies, so it isn\'t part of this organisation\'s reports.');
  if (account && allowed(ctx, 'ledger.view')) return one({ report: 'account-movement', account: account.id, ...dates(true) });
  if (/\b(pay ?slips?|pay ?roll|pay runs?|paye|p45|p60|salary|earns?|wages?)\b/.test(t)) throw new UserError(`The assistant doesn't read anybody's pay. ${allowed(ctx, 'payroll.view') ? 'Look under Payroll, or at the payroll reports.' : 'Your own payslips are under Payslips.'}`);

  // Next, a report whose title is close to the question, and last of all a search for its words.
  const near = readable(ctx).filter((r) => !r.needs.some((n) => ['account', 'supplier', 'customer', 'bank'].includes(n))).map((r) => ({ r, s: similarity(r.title, question), n: tokens(r.title).size })).filter((x) => x.s >= 0.75 && x.n > 1).sort((a, b) => b.s - a.s || b.n - a.n)[0];
  if (near) return one({ report: near.r.id, ...dates() });
  const topic = topicOf(question);
  if (topic) { const f = await look(ctx, { text: topic }); if (f.result?.rows.length) return { found: [f], lead, basis }; }
  return { found: [], lead, basis };
}

const FILLER = new Set('please can could would you me my our us we i the a an every each all any of to for from in on at by with and or is are was were be been has have had do does did what which who when where why how find show list get give tell explain prepare calculate retrieve look up about relating related regarding concerning connected that this these those it its there invoice bill record document transaction last year month week quarter financial before after since between during until this'.split(' '));
/** What a question is about, once the words that only ask are taken away. */
export function topicOf(q: string): string {
  return q.toLowerCase().replace(/[’']s\b/g, '').replace(new RegExp(`(\\b\\d{1,2}(st|nd|rd|th)?( of)? )?\\b${MONTH}\\b|\\b20\\d\\d([/-]\\d\\d)?\\b|£\\s?[\\d,.]+k?`, 'g'), ' ').split(/[^a-z0-9&-]+/).filter((w) => w.length > 1 && !FILLER.has(w) && !FILLER.has(w.replace(/s$/, ''))).join(' ');
}
/** An amount quoted in a question, such as £48,000 or £48k, in pence. */
export function claimed(q: string): number | null {
  const m = /£\s?([\d,]+(?:\.\d+)?)\s?(k|m|thousand|million)?\b/i.exec(q);
  if (!m) return null;
  const v = Number(m[1].replace(/,/g, '')), by = /^(k|thousand)$/i.test(m[2] ?? '') ? 1_000 : /^(m|million)$/i.test(m[2] ?? '') ? 1_000_000 : 1;
  return Number.isFinite(v) && v > 0 ? Math.round(v * by * 100) : null;
}
