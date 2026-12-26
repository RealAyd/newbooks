import { describe, expect, it } from 'vitest';
import names from './ct/names.json';
import { SAMPLES, workings } from './ct/samples';
import { at, every, type Node, readXml, words } from '@/server/connect/xml';
import { KINDS, type Kind, rule } from '@/server/filing/computation';
import { CT_DICTIONARY, workingsPage } from '@/server/filing/workings';

const IX = 'http://www.xbrl.org/2013/inlineXBRL';
/** Everything tagged on a page, with the day or the days it is for. */
function facts(page: string) {
  const root = readXml(page), all: Node[] = [], walk = (n: Node) => { all.push(n); for (const k of n.kids) if (typeof k !== 'string') walk(k); }; walk(root);
  const place = new Map(all.filter((n) => n.name.endsWith('context')).map((n) => { const p = n.kids.find((k): k is Node => typeof k !== 'string' && k.name.endsWith('period'))!; return [n.attrs.id, words(p).replace(/\s+/g, '')]; }));
  return all.filter((n) => /non(Fraction|Numeric)$/.test(n.name)).map((n) => ({ name: n.attrs.name.replace('ct:', ''), when: place.get(n.attrs.contextRef)!, value: words(n), number: /Fraction$/.test(n.name) ? +words(n).replace(/,/g, '') * (n.attrs.sign === '-' ? -1 : 1) : null }));
}
const text = (page: string) => page.replace(/<style[\s\S]*?<\/style>/, '').replace(/<[^>]+>/g, ' ').replace(/&#163;/g, '£').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const the = (name: string) => SAMPLES.find((s) => s.name === name)!;

describe('the tax computation as a page', () => {
  it('uses no tag that HMRC doesn\'t print in its own documents', () => {
    const known = new Set(names), used = new Set([...SAMPLES.flatMap((s) => facts(workingsPage(workings(s))).map((f) => f.name)), ...(Object.keys(KINDS) as Kind[]).flatMap((k) => rule(k).tag ?? [])]);
    expect([...used].filter((n) => !known.has(n))).toEqual([]); expect(used.size).toBeGreaterThan(55);
  });
  it('says who and when in the way HMRC checks against the form', () => {
    for (const s of SAMPLES) {
      const page = workingsPage(workings(s)), said = facts(page), one = (n: string) => { const f = said.filter((x) => x.name === n); expect(f.length, n).toBe(1); return f[0]; }, day = (d: string) => d.split('-').reverse().join('/'), w = s.worked;
      expect(one('CompanyName').value).toBe(s.company.name); expect(one('TaxReference').value).toBe(s.utr);
      expect(['PeriodOfAccountStartDate', 'PeriodOfAccountEndDate', 'StartOfPeriodCoveredByReturn', 'EndOfPeriodCoveredByReturn'].map((n) => one(n).value)).toEqual([w.accounts.from, w.accounts.to, w.from, w.to].map(day));
      expect(page.startsWith('<html')).toBe(true); expect(page).not.toMatch(/<script|<form|<!DOCTYPE|<\?xml/); expect(page).toContain(`scheme="http://www.companieshouse.gov.uk/">${s.company.number}<`);
      expect(page.match(/<title>(.*?)<\/title>/)?.[1]).toBe(`${s.company.name.replace(/&/g, '&amp;')} &#8211; Computation`);
    }
  });
  it('gives the figures that the tax was worked out from', () => {
    const { worked: w } = the('builders'), said = facts(workingsPage(workings(the('builders')))), n = (name: string, when?: string) => said.filter((f) => f.name === name && (!when || f.when === when)).map((f) => f.number);
    expect(n('ProfitLossPerAccounts')).toEqual([128_400]); expect(n('AdjustedProfitForThePeriod')).toEqual([w.adjusted]); expect(n('AdjustmentsDepreciation')).toEqual([29_550]); expect(n('AdjustmentsPropertyReceiptsPerAccounts')).toEqual([7_200]);
    expect(new Set(n('TotalCapitalAllowances'))).toEqual(new Set([w.plant.total]));
    // What a pool starts with is dated the day before, so that it is the same figure as the end of the period before.
    expect([n('MainPoolWrittenDownValue', '2026-03-31'), n('MainPoolWrittenDownValue', '2027-03-31')]).toEqual([[21_400], [w.plant.main.end]]);
    expect(n('MainPoolTotalAllowances')[0]! + n('SpecialRatePoolTotalAllowances')[0]!).toBe(w.plant.total);
  });
  it('gives a loss as a loss, and leaves out whatever doesn\'t apply', () => {
    const page = workingsPage(workings(the('cafe'))), said = facts(page), t = text(page);
    expect(said.filter((f) => /^Adjusted(Loss|ProfitFor)/.test(f.name)).map((f) => [f.name, f.number])).toEqual([['AdjustedLossOfPeriod', 11_485]]); expect(t).toContain('Adjusted Profit/(Loss) ( 11,485 )');
    expect(t).toContain('(90 x 18% + 275 x 14%) / 365 days is 14.99%'); expect(t).toContain('What was left in the pool is no more than £1,000, so all of it is written off.'); expect(t).toContain('can\'t be carried forward');
    for (const not of ['UK property', 'Loans to participators', 'Marginal relief', 'Part 4', 'Part 5', 'Additions Analysis', 'First-year Allowances', 'AIA']) expect(t).not.toContain(not);
    expect(text(workingsPage(workings(the('bakery'))))).not.toMatch(/Special Rate pool|Disposals|Trading losses|Part 5|Part 6|donations/);
  });
  it('explains how a long set of accounts was shared out', () => {
    const a = text(workingsPage(workings(the('studio-first')))), b = text(workingsPage(workings(the('studio-second'))));
    expect(a).toContain('The accounts cover 483 days, from 04/12/2025 to 31/03/2027. The trading result is shared out by days, and 365 of them fall in this accounting period.'); expect(b).toContain('What the first accounting period didn\'t take belongs to this one.');
    expect(b).toContain('so 118/365 of that for this period, rounded up'); expect(a).not.toContain('shorter than a year');
  });
  it('says that a draft is a draft, prints what the company wants to add, and never shows a nothing below nothing', () => {
    const s = the('builders'), draft = workingsPage(workings(s, true));
    expect(text(draft)).toContain('Draft. This computation isn\'t part of a finished return yet.'); expect(text(workingsPage(workings(s)))).not.toContain('Draft');
    expect(text(draft)).toContain('Notes from the company The company moved its yard in June 2026.');
    for (const x of SAMPLES) { const t = text(workingsPage(workings(x))); expect(t).not.toMatch(/-0\b|NaN|undefined|\(0\)|null/); expect(t).toMatch(/Tax payable £/); }
  });
  it('can\'t be taken for one that HMRC would accept while its dictionary isn\'t here', () => {
    expect(CT_DICTIONARY).toBeNull(); const root = readXml(workingsPage(workings(the('bakery'))));
    expect(JSON.stringify(root)).toContain('https://practice.invalid/computation.xsd'); expect(at(root, 'head/title')).toBeTruthy(); expect(every(root, 'body')).toHaveLength(1); expect(workingsPage(workings(the('bakery')))).toContain(`xmlns:ix="${IX}"`);
  });
});
