import { describe, expect, test } from 'vitest';
import { at, every, inner, markOf, readXml, words, wordsAt } from '@/server/connect/xml';
import { boxes, boxesOf, CT_SPACE, DECLARATION, formOf, lacking, paidBack, readable, returnMessage, type Box, type FormIn } from '@/server/filing/ct600';
import { compute, type TaxIn } from '@/server/filing/computation';
import { workingsPage } from '@/server/filing/workings';
import { pages } from './accounts/samples';
import { DAY, formIn, message, returns, sample, wrong } from './ct/forms';
import { SAMPLES, workings } from './ct/samples';

/** The boxes of a form by their number. A box that is there more than once gives each value in turn. */
const byBox = (list: Box[]): Record<string, string[]> => { const out: Record<string, string[]> = {}; for (const b of list) (out[b.box] ??= []).push(b.value); return out; };
const of = (name: string, over: Partial<FormIn> = {}) => byBox(boxes(formIn(sample(name), over)));
const YEAR = { from: '2026-04-01', to: '2027-03-31' };
const given = (o: Partial<TaxIn>): TaxIn => ({ ...YEAR, accounts: YEAR, before: 0, entries: [], extras: [], bought: [], sold: [], pools: { main: 0, special: 0 }, others: 0, losses: { early: 0, later: 0 }, use_loss: true, associated: 0, holding: false, lent: [], owing: 0, paid: 0, ...o });
const sales = (amount: number) => ({ id: 's', code: '4000', name: 'Sales', heading: 'turnover' as const, control: null, amount, kind: 'trade' as const });

describe('the form for an ordinary year', () => {
  const b = of('bakery');
  test('says who the company is and which year it is for', () => {
    expect([b['1'], b['2'], b['3'], b['4'], b['30'], b['35']]).toEqual([['Hollin Bakery Ltd'], ['99034567'], ['8596148860'], ['0'], ['1 April 2026'], ['31 March 2027']]);
    expect(b['80']).toEqual(['Yes', 'Yes']);
    expect(b['85'] ?? b['50'] ?? b['95'] ?? b['40']).toBeUndefined();
  });
  test('carries the income and the tax from the calculation', () => {
    // Profit 41,350, plus depreciation 4,800, less interest 212, less allowances of 3,250 and 14% of 9,600.
    expect([b['145'], b['155'], b['165'], b['170'], b['235'], b['300'], b['315']]).toEqual([['£318,260'], ['£41,344'], ['£41,344'], ['£212'], ['£41,556'], ['£41,556'], ['£41,556']]);
    expect([b['326'], b['329'], b['330'], b['335'], b['340'], b['345'], b['430'], b['440']]).toEqual([['0'], ['Yes'], ['2026'], ['£41,556'], ['19%'], ['£7,895.64'], ['£7,895.64'], ['£7,895.64']]);
    expect([b['475'], b['510'], b['525'], b['600']]).toEqual([['£7,895.64'], ['£7,895.64'], ['£7,895.64'], ['£7,895.64']]);
    expect(b['435'] ?? b['380'] ?? b['480'] ?? b['595'] ?? b['605'] ?? b['865']).toBeUndefined();
  });
  test('says what was claimed on equipment and what was spent', () => {
    expect([b['690'], b['705'], b['775']]).toEqual([['£3,250'], ['£4,594'], ['£3,250']]);
    expect(b['695'] ?? b['700'] ?? b['710'] ?? b['725'] ?? b['726'] ?? b['760'] ?? b['770']).toBeUndefined();
  });
  test('gives the bank account and the declaration', () => {
    expect([b['920'], b['925'], b['930'], b['935'], b['975'], b['985']]).toEqual([['Tarnwick & District Bank'], ['401122'], ['00123456'], ['Hollin Bakery Ltd'], ['Zoe Nunez-O\'Brien'], ['Director']]);
    expect(of('bakery', { bank: null })['920']).toBeUndefined();
    expect(DECLARATION).toMatch(/^I declare that the information I have given on this Company Tax Return .* prosecuted\.$/);
  });
});

describe('the form for a company with nearly everything', () => {
  const b = of('builders');
  test('sets earlier losses and gifts against the right income', () => {
    expect([b['155'], b['160'], b['165'], b['170'], b['190'], b['235'], b['285'], b['295'], b['300'], b['305'], b['315']]).toEqual([['£61,445'], ['£12,000'], ['£49,445'], ['£565'], ['£6,300'], ['£56,310'], ['£8,500'], ['£8,500'], ['£47,810'], ['£1,500'], ['£46,310']]);
    expect(b['620']).toEqual(['£6,000']);
  });
  test('charges the main rate and gives marginal relief, with the other company counted', () => {
    expect([b['326'], b['329'], b['340'], b['345'], b['430'], b['435'], b['440']]).toEqual([['1'], ['Yes'], ['25%'], ['£11,577.50'], ['£11,577.50'], ['£965.29'], ['£10,612.21']]);
  });
  test('adds the tax on the loan and takes off what was paid', () => {
    expect([b['475'], b['480'], b['510'], b['525'], b['595'], b['600']]).toEqual([['£10,612.21'], ['£1,787.50'], ['£12,399.71'], ['£12,399.71'], ['£5,000.00'], ['£7,399.71']]);
  });
  test('puts each kind of equipment in its own box', () => {
    // The electric car's allowance has no box of its own for a period that began in April 2026, so HMRC says to use "other allowances".
    expect([b['690'], b['695'], b['705'], b['725'], b['760'], b['770'], b['775']]).toEqual([['£52,100'], ['£10,999'], ['£44,821'], ['£31,000'], ['£31,000'], ['£9,400'], ['£65,450']]);
    expect(b['726']).toBeUndefined();
  });
  test('has the page about loans, a line for each person and each repayment', () => {
    expect(b['95']).toEqual(['Yes']);
    expect([b['A5'], b['A10'], b['A15'], b['A20'], b['A25'], b['A30'], b['A40'], b['A45'], b['A75'], b['A80']]).toEqual([['No'], ['Joan Pike', '£9,000'], ['£9,000'], ['£3,177.50'], ['Joan Pike', '£4,000', '14 May 2027'], ['£4,000'], ['£4,000'], ['£1,390.00'], ['£9,000'], ['£1,787.50']]);
    expect(b['A35']).toBeUndefined();
    expect(of('builders', { released: true })['A5']).toEqual(['Yes']);
  });
});

describe('the form in other cases', () => {
  test('a loss leaves the profit boxes at nothing and goes in the box for losses', () => {
    const b = of('cafe');
    expect([b['155'], b['165'], b['170'], b['235'], b['275'], b['295'], b['300'], b['315'], b['440'], b['525'], b['780']]).toEqual([['£0'], ['£0'], ['£85'], ['£85'], ['£85'], ['£85'], ['£0'], ['£0'], ['£0.00'], ['£0.00'], ['£11,485']]);
    expect(b['330'] ?? b['430'] ?? b['475'] ?? b['510'] ?? b['600'] ?? b['305']).toBeUndefined();
    expect([b['695'], b['710']]).toEqual([['£800'], ['£2,100']]);
  });
  test('accounts longer than a year make two returns, each with its own share', () => {
    const one = of('studio-first'), two = of('studio-second');
    expect([one['30'], one['35'], two['30'], two['35']]).toEqual([['4 December 2025'], ['3 December 2026'], ['4 December 2026'], ['31 March 2027']]);
    expect([one['50'], one['85'], one['80'], two['50'], two['85'], two['80']]).toEqual([['Yes'], ['Yes'], ['Yes'], ['Yes'], ['Yes'], ['Yes']]);
    expect([one['145'], two['145']]).toEqual([['£111,843'], ['£36,157']]);
    // The first return spans two of HMRC's years, and the second is inside one.
    expect([one['330'], one['335'], one['345'], one['380'], one['385'], one['395'], one['430']]).toEqual([['2025'], ['£13,344'], ['£2,535.36'], ['2026'], ['£27,932'], ['£5,307.08'], ['£7,842.44']]);
    expect([two['330'], two['380'], two['315'], two['430']]).toEqual([['2026'], undefined, ['£14,265'], ['£2,710.35']]);
  });
  test('tax paid over is asked back', () => {
    const w = compute(given({ before: 20_000, entries: [sales(90_000)], paid: 5_000_00 })), b = byBox(boxes(formIn({ ...sample('bakery'), worked: w })));
    expect([b['40'], b['440'], b['595'], b['605'], b['865']]).toEqual([['Yes'], ['£3,800.00'], ['£5,000.00'], ['£1,200.00'], ['£1,200.00']]);
    expect(b['600']).toBeUndefined();
  });
  test('tax paid exactly leaves nothing outstanding', () => {
    const w = compute(given({ before: 20_000, entries: [sales(90_000)], paid: 3_800_00 })), b = byBox(boxes(formIn({ ...sample('bakery'), worked: w })));
    expect([b['595'], b['600'], b['605'], b['40']]).toEqual([['£3,800.00'], ['£0.00'], undefined, undefined]);
  });
  test('a year that began before April 2026 uses the box for cars with no emissions', () => {
    const y = { from: '2026-01-01', to: '2026-12-31' }, w = compute(given({ ...y, accounts: y, before: 60_000, entries: [sales(200_000)], bought: [{ id: 'e', name: 'Electric car', on: '2026-05-01', cost: 30_000, plant: 'zero' }] })), b = byBox(boxes(formIn({ ...sample('bakery'), worked: w })));
    expect([b['726'], b['725'], b['760'], b['775']]).toEqual([['£30,000'], undefined, ['£30,000'], undefined]);
  });
  test('a director who borrowed before and after the rate went up is charged each part at its own rate', () => {
    const b = of('garage');
    // 4,000 at 33.75% and 6,000 at 35.75%.
    expect([b['A10'], b['A15'], b['A20'], b['A75'], b['A80'], b['480'], b['726'], b['760']]).toEqual([['Owen Fell', '£10,000'], ['£10,000'], ['£3,495.00'], ['£10,000'], ['£3,495.00'], ['£3,495.00'], ['£24,500'], ['£24,500']]);
    expect(b['A25'] ?? b['A40'] ?? b['A45'] ?? b['725']).toBeUndefined();
  });
  test('a company that owes nothing and did nothing still makes a whole form', () => {
    const b = byBox(boxes(formIn({ ...sample('bakery'), worked: compute(given({})) })));
    expect([b['145'], b['155'], b['165'], b['315'], b['440'], b['525']]).toEqual([['£0'], ['£0'], ['£0'], ['£0'], ['£0.00'], ['£0.00']]);
    expect(b['235'] ?? b['300'] ?? b['600']).toBeUndefined();
  });
  test('money paid back is never more than was owed, and only counts in the nine months after the year', () => {
    const w = compute(given({ before: 30_000, entries: [sales(100_000)], lent: [{ name: 'Ann', owed: 5_000, early: 0, back: [{ on: '2027-03-31', amount: 900, how: 'repaid' }, { on: '2027-06-01', amount: 3_000, how: 'repaid' }, { on: '2027-04-10', amount: 4_000, how: 'released' }, { on: '2028-01-01', amount: 500, how: 'repaid' }] }], owing: 5_000 }));
    expect(paidBack(w)).toEqual([{ name: 'Ann', on: '2027-04-10', amount: 4_000, how: 'released' }, { name: 'Ann', on: '2027-06-01', amount: 1_000, how: 'repaid' }]);
    const b = byBox(boxes(formIn({ ...sample('bakery'), worked: w })));
    expect([b['A25'], b['A30'], b['A35'], b['A40'], b['A80'], b['480']]).toEqual([['Ann', '£4,000', '10 April 2027', 'Ann', '£1,000', '1 June 2027'], ['£1,000'], ['£4,000'], ['£5,000'], ['£0.00'], ['£0.00']]);
  });
});

describe('what HMRC can read', () => {
  test('names are written in plain letters, and cut to what the form holds', () => {
    expect(readable('Zoë  Núñez-O’Brien & Søn (2019) £5 #1 Ltd', 56)).toBe('Zoe Nunez-O\'Brien & Son (2019) 5 1 Ltd');
    expect(readable('Łódź “Bäckerei” – Straße €', 56)).toBe('Lodz Backerei - Strasse');
    expect(readable(`${'A'.repeat(54)} BC Ltd`, 56)).toBe(`${'A'.repeat(54)} B`);
    expect(readable(`${'A'.repeat(55)} BC Ltd`, 56)).toBe('A'.repeat(55));
  });
  test('every amount is written the way HMRC asks, and nothing is on the form that has no box', () => {
    for (const s of SAMPLES) {
      const form = formOf(formIn(s)), top = readXml(`<Form>${form}</Form>`);
      for (const m of form.matchAll(/>(-?\d*\.\d*)</g)) expect(m[1]).toMatch(/^(0|[1-9]\d*)\.\d\d$/);
      expect(boxesOf(form).length).toBeGreaterThan(20);
      expect(inner(top, '*').map((n) => n.name).slice(0, 4)).toEqual(['CompanyInformation', 'ReturnInfoSummary', 'Turnover', 'CompanyTaxCalculation']);
      expect(form).not.toMatch(/<(\w+)><\/\1>(?<!<Income><\/Income>)/);
    }
    expect(() => boxesOf('<Surprise>1.00</Surprise>')).toThrow('NewBooks has no box for');
  });
  test('says what stops a form from being written', () => {
    const fine = formIn(sample('bakery'));
    expect(lacking(fine, DAY)).toEqual([]);
    expect(lacking(fine, '2027-03-30')).toEqual(['The period hasn\'t ended yet.']);
    expect(lacking({ ...fine, company: { name: '£', number: 'sc 12', utr: '12345' } }, DAY)).toEqual(['HMRC\'s reference for the company, its UTR, has to be ten digits.', 'The company\'s name is needed.', 'The company\'s number isn\'t one that HMRC can read.']);
    expect(lacking({ ...fine, declared: { name: 'Z', as: '' } }, DAY)).toHaveLength(2);
    expect(lacking({ ...fine, bank: { bank: 'Tarnwick Bank', sort: '40-11-22', account: '123456', name: 'Hollin' } }, DAY)[0]).toMatch(/^The bank details for a repayment aren't complete/);
    expect(lacking(formIn(sample('builders')), '2027-05-13')).toEqual(['A loan can only be shown as paid back once it has been. One of the dates is still to come.']);
    const held = compute(given({ before: 10_000, entries: [sales(50_000)], holding: true })), early = { from: '2022-04-01', to: '2023-03-31' }, old = compute(given({ ...early, accounts: early }));
    expect(lacking({ ...fine, worked: held }, DAY).join(' ')).toMatch(/exists mainly to hold investments/);
    expect(lacking({ ...fine, worked: old }, DAY).join(' ')).toMatch(/from 1 April 2023/);
  });
});

describe('the message that carries the return', () => {
  const s = sample('builders'), form = formOf(formIn(s)), files = { computation: { name: 'computation 2027-03-31.html', html: workingsPage(workings(s)) }, accounts: { name: 'accounts/2027.html', html: `\ufeff<?xml version="1.0"?>\n${pages()['small-members'].replace(/^<\?xml[^>]*\?>\s*/, '')}` } };
  const m = returnMessage({ form, utr: s.utr, to: s.worked.to, sender: 'Agent', ...files }), body = readXml(`<Body>${m.xml}</Body>`), top = at(body, 'IRenvelope');
  test('has HMRC\'s header, with the company\'s reference as the key and a mark over all of it', () => {
    expect(top?.attrs.xmlns).toBe(CT_SPACE);
    expect(inner(at(top, 'IRheader'), '*').map((n) => n.name)).toEqual(['Keys', 'PeriodEnd', 'DefaultCurrency', 'IRmark', 'Sender']);
    expect([at(top, 'IRheader/Keys/Key')?.attrs.Type, wordsAt(top, 'IRheader/Keys/Key'), wordsAt(top, 'IRheader/PeriodEnd'), wordsAt(top, 'IRheader/Sender')]).toEqual(['UTR', '1234567895', '2027-03-31', 'Agent']);
    expect(wordsAt(top, 'IRheader/IRmark')).toBe(m.mark);
    expect(markOf(body)).toBe(m.mark);
    expect(m.shown).toMatch(/^[A-Z2-7]{32}$/);
    expect(at(top, 'CompanyTaxReturn')?.attrs.ReturnType).toBe('new');
  });
  test('keeps the form exactly as it was declared', () => {
    expect(m.xml).toContain(`<CompanyTaxReturn ReturnType="new">${form}<AttachedFiles>`);
  });
  test('carries the computation first and then the accounts, each as the page that was made', () => {
    const sent = inner(at(top, 'CompanyTaxReturn/AttachedFiles/XBRLsubmission'), '*');
    expect(sent.map((n) => n.name)).toEqual(['Computation', 'Accounts']);
    const [comp, acc] = sent.map((n) => at(n, 'Instance/EncodedInlineXBRLDocument')!), page = (n: typeof comp) => Buffer.from(words(n), 'base64').toString('utf8');
    expect([comp.attrs.Filename, acc.attrs.Filename]).toEqual(['computation 2027-03-31.html', 'accounts-2027.html']);
    expect(page(comp)).toBe(files.computation.html.replace(/^<\?xml[^>]*\?>\s*/, ''));
    // HMRC wants the page without its first line, which says it is XML.
    expect(page(acc).startsWith('<html')).toBe(true);
    expect(page(acc)).toContain('Calder &amp; Finch Ltd');
  });
  test('sample messages are whole, and the wrong ones differ only where they are meant to', () => {
    const good = returns(), bad = wrong();
    expect(Object.keys(good).length).toBeGreaterThan(SAMPLES.length);
    expect(Object.keys(bad).every((name) => name.startsWith('bad-'))).toBe(true);
    for (const text of [...Object.values(good), ...Object.values(bad)]) { const g = readXml(text); expect(wordsAt(g, 'Header/MessageDetails/Class')).toBe('HMRC-CT-CT600'); expect(wordsAt(g, 'Body/IRenvelope/IRheader/IRmark')).toBe(markOf(at(g, 'Body')!)); expect(every(g, 'Key').map(words)).toEqual([wordsAt(g, 'Body/IRenvelope/CompanyTaxReturn/CompanyInformation/Reference') === '8596148861' ? '8596148860' : wordsAt(g, 'Body/IRenvelope/CompanyTaxReturn/CompanyInformation/Reference'), wordsAt(g, 'GovTalkDetails/Keys/Key')]); }
    expect(message(sample('bakery'))).toContain('<Sender>Company</Sender>');
  });
});
