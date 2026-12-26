import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { accountsPage, type AccountsIn } from '@/server/filing/accounts';
import { every, type Node, readXml, words } from '@/server/connect/xml';
import { html, Tags } from '@/server/filing/ixbrl';
import { type Detail, tagOf } from '@/server/filing/detail';
import { totals } from '@/server/filing/figures';
import { headingOf } from '@/server/filing/headings';
import { CHART } from '@/server/domain/ledger';
import { bakery, builders, newcomer, pages, sleeper } from './accounts/samples';

type Dictionary = { names: Record<string, { kind: string; at: 'instant' | 'duration'; by: string[][] }>; groupings: Record<string, { usual: string | null; of: string[] }> };
const dictionary: Dictionary = JSON.parse(readFileSync(new URL('./accounts/dictionary.json', import.meta.url), 'utf8'));

interface Said { name: string; at: string; from: string | null; to: string; split: Record<string, string>; unit: string | null; kind: 'number' | 'words'; text: string }
/** Everything a page says, the way a computer reads it. */
function read(page: string): Said[] {
  const root = readXml(page), places = new Map(every(root, 'context').map((c) => {
    const split = Object.fromEntries([...every(c, 'explicitMember').map((m) => [m.attrs.dimension, words(m)]), ...every(c, 'typedMember').map((m) => [m.attrs.dimension, words(m)])]);
    const day = (n: string) => { const [x] = every(c, n); return x ? words(x) : null; };
    return [c.attrs.id, { from: day('startDate'), to: day('endDate') ?? day('instant')!, split }];
  }));
  const units = new Map(every(root, 'unit').map((u) => [u.attrs.id, words(u)]));
  const one = (n: Node, kind: Said['kind']): Said => { const at = places.get(n.attrs.contextRef)!; return { name: n.attrs.name, at: n.attrs.contextRef, ...at, unit: n.attrs.unitRef ? units.get(n.attrs.unitRef)! : null, kind, text: `${n.attrs.sign ?? ''}${words(n)}` }; };
  return [...every(root, 'nonFraction').map((n) => one(n, 'number')), ...every(root, 'nonNumeric').map((n) => one(n, 'words'))];
}
/** What people see: the page without its tags. */
const seen = (page: string): string => page.replace(/<div style="display:none">[\s\S]*?<\/ix:header>\s*<\/div>/, '').replace(/<style[\s\S]*?<\/style>/, '').replace(/<\/(p|td|th|h\d|tr)>|<br\/>/g, ' ').replace(/<[^>]+>/g, '').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

const all = pages();

describe('the names on the figures', () => {
  it.each(Object.keys(all))('all exist, and are used the way the dictionary says, in %s', (name) => {
    const wrong: string[] = [];
    for (const s of read(all[name])) {
      const known = dictionary.names[s.name];
      if (!known) { wrong.push(`${s.name} isn't in the dictionary`); continue; }
      if ((known.at === 'instant') !== (s.from === null)) wrong.push(`${s.name} is for ${known.at === 'instant' ? 'a day' : 'a period'}`);
      const unit = { money: 'iso4217:GBP', shares: 'xbrli:shares', number: 'xbrli:pure' }[known.kind] ?? null;
      if (unit !== s.unit || (unit !== null) !== (s.kind === 'number')) wrong.push(`${s.name} is ${known.kind}, not ${s.unit ?? 'words'}`);
      if (known.kind === 'fixed' ? !page(name, s) : known.kind === 'boolean' ? !['true', 'false'].includes(s.text) : !s.text) wrong.push(`${s.name} says "${s.text}"`);
      const by = Object.keys(s.split);
      if (by.length && !known.by.some((g) => by.every((d) => g.includes(d)))) wrong.push(`${s.name} can't be split by ${by.join(' and ')}`);
      for (const [d, m] of Object.entries(s.split)) {
        const g = dictionary.groupings[d];
        if (!g) wrong.push(`${d} isn't a grouping`); else if (d.includes(':X-') ? !/^\d+$/.test(m) : !g.of.includes(m)) wrong.push(`${m} isn't in ${d}`);
      }
      // A grouping with no usual member needs one to be chosen, or the figure means nothing.
      for (const g of known.by) for (const d of g) if (g.length === 1 && dictionary.groupings[d] && dictionary.groupings[d].usual === null && !(d in s.split)) wrong.push(`${s.name} needs a choice from ${d}`);
    }
    expect(wrong).toEqual([]);
  });
  // Names with a fixed meaning carry no words of their own, so what they hold is what the page shows there.
  const page = (name: string, s: Said) => all[name].includes(`name="${s.name}" contextRef="${s.at}" format="ixt:nocontent"`);

  it('are given to everybody who has a number on the page', () => {
    for (const [name, text] of Object.entries(all)) {
      const said = read(text), people = new Set(said.map((s) => s.split['bus:EntityOfficersDimension']).filter(Boolean)), named = new Set(said.filter((s) => s.name === 'bus:NameEntityOfficer').map((s) => s.split['bus:EntityOfficersDimension']));
      expect([...people].filter((p) => !named.has(p)), name).toEqual([]);
    }
  });
  it('give each fact one value, however often it is on the page', () => {
    for (const text of Object.values(all)) {
      const values = new Map<string, string>();
      for (const s of read(text)) { const key = `${s.name} ${s.at}`; if (s.kind === 'number') { expect(values.get(key) ?? s.text, key).toBe(s.text); values.set(key, s.text); } }
    }
  });
  it('refuse to say two things about one fact, except in a draft', () => {
    const o = { company: '99000001', names: {}, entry: 'x' }, day = { to: '2027-03-31' };
    const t = new Tags(o);
    t.money('core:Equity', 100, day); t.money('core:Equity', 100, day);
    expect(() => t.money('core:Equity', 101, day)).toThrow('core:Equity is given as both 100 and 101 on one page.');
    const draft = new Tags({ ...o, draft: true });
    draft.money('core:Equity', 100, day);
    expect(draft.money('core:Equity', 101, day).text).toContain('101');
  });
  it('make text safe', () => {
    expect(html`<p>${'a < b & "c" £5 \u0001 \u{1F600}'}</p>`.text).toBe('<p>a &lt; b &amp; &quot;c&quot; &#163;5  &#128512;</p>');
    expect(all['micro-members']).toContain('Zo&#235; O\'Brien &amp; Co &lt;test&gt;');
  });
  it('keep to what both offices take: no scripts, no pictures from elsewhere, plain characters only', () => {
    for (const [name, text] of Object.entries(all)) {
      expect(text, name).not.toMatch(/<script|<form|<img|<!--|<!DOCTYPE/i);
      expect(/^[\x09\x0a\x20-\x7e]*$/.test(text), name).toBe(true);
      expect(text.startsWith('<?xml version="1.0"?>\n<html'), name).toBe(/public|with-profit/.test(name));
    }
  });
});

describe('what the accounts say', () => {
  it('shows a micro-entity in the shorter layout, with the notes under the balance sheet', () => {
    const text = seen(all['micro-members']);
    expect(text).toContain('Unaudited micro-entity accounts for the year from 1 April 2026 to 31 March 2027');
    expect(text).toMatch(/Turnover 318,261 290,110 Other income 1,234 – Cost of raw materials and consumables \(121,005\) \(118,021\) Staff costs \(98,450\) \(91,200\)/);
    expect(text).toContain('micro-entity provisions of the Companies Act 2006 and with FRS 105');
    expect(text).toContain('On average the company employed 4 people during the year (last year: 3).');
    expect(text.indexOf('Notes')).toBeGreaterThan(text.indexOf('approved by the board of directors on 12 June 2027 and signed on its behalf by: Martha Hollin'));
    expect(text).not.toContain('Directors\' report');
  });
  it('leaves the profit and loss account out of the public copy unless the directors want it there', () => {
    const [members, open, shown] = ['micro-members', 'micro-public', 'micro-with-profit'].map((n) => seen(all[n]));
    expect(members).toContain('Profit and loss account'); expect(open).not.toContain('Profit and loss account'); expect(open).not.toContain('318,261'); expect(shown).toContain('318,261');
    expect(open).toContain('They have been delivered in accordance with the provisions applicable to companies subject to the small companies regime.');
    expect(shown).not.toContain('delivered in accordance'); expect(members).not.toContain('delivered in accordance');
  });
  it('says so on the balance sheet when a small company leaves it out, and leaves out the notes about it', () => {
    const [members, open, shown] = ['small-members', 'small-public', 'small-with-profit'].map((n) => seen(all[n])), chosen = 'The directors have chosen not to deliver a copy of the company\'s profit and loss account to the registrar.';
    expect(open).toContain(chosen); expect(members).not.toContain(chosen); expect(shown).not.toContain(chosen);
    for (const words of ['Tax on that at the rate above', 'Overheads include £12,000', 'Profit and loss account in the balance sheet']) { expect(members, words).toContain(words); expect(open, words).not.toContain(words); expect(shown, words).toContain(words); }
    expect(members).toContain('Directors\' report'); expect(open).not.toContain('Directors\' report'); expect(shown).not.toContain('Directors\' report');
    expect(open).toContain('have been delivered in accordance with the same provisions'); expect(members).not.toContain('been delivered');
  });
  it('has the words Companies House looks for above the signature', () => {
    for (const name of ['micro-public', 'small-public', 'first-public']) {
      const text = seen(all[name]), upTo = text.slice(0, text.indexOf('approved by the'));
      for (const words of [/exemption from audit under section 477 of the Companies Act 2006/, /members have not required the company to obtain an audit/, /directors acknowledge their responsibilities .*Companies Act 2006/, /prepared in accordance with .*provisions/]) expect(upTo, `${name} ${words}`).toMatch(words);
    }
    expect(seen(all['dormant-public'])).toContain('under section 480 of the Companies Act 2006 relating to dormant companies');
    expect(seen(all['dormant-public'])).not.toContain('Profit and loss');
  });
  it('numbers the notes of a small company, and points to them from the statements', () => {
    const text = seen(all['small-members']), numbers = [...text.matchAll(/(\d+)\. ([A-Z][^0-9.]+?) (?=[A-Z0-9])/g)].map((m) => Number(m[1])).filter((n, i, xs) => n === i + 1 || xs[i - 1] === n - 1);
    expect(numbers.length).toBeGreaterThan(15);
    const at = (title: string) => new RegExp(`(\\d+)\\. ${title}`).exec(text)![1];
    expect(text).toContain(`Tangible assets ${at('Tangible fixed assets')} 67,110 70,110`);
    expect(text).toContain(`Tax on profit ${at('Tax')} (38,153) (22,002)`);
    expect(text).toContain(`Called up share capital ${at('Share capital')} 1,000 1,000`);
  });
  it('shows brackets for what is taken off and for what is less than nothing, and tags only the second as negative', () => {
    const said = read(all['first-members']), value = (name: string) => said.filter((s) => s.name === name).map((s) => s.text);
    expect(value('core:ProfitLoss')).toEqual(['-7,250']); expect(value('core:NetAssetsLiabilities')).toEqual(['-7,250']); expect(value('core:Creditors')).toEqual(['8,450']);
    expect(seen(all['first-members'])).toMatch(/Loss \(7,250\)/);
    expect(seen(all['first-members'])).toContain('Creditors: amounts falling due within one year (8,450) Net current liabilities (7,250)');
  });
  it('explains a period that isn\'t a year', () => {
    const text = seen(all['first-members']);
    expect(text).toContain('for the period from 4 December 2025 to 31 March 2027'); expect(text).toContain('which isn\'t a year. It starts on the day the company was formed');
    expect(text).not.toMatch(/for the year/i);
  });
  it('is marked as a draft until the directors have approved it', () => {
    const text = seen(all['small-draft']);
    expect(text).toContain('Draft. The directors haven\'t approved these accounts.'); expect(text).toContain('These accounts were approved by the board of directors on: Director');
    expect(read(all['small-draft']).map((s) => s.name)).not.toContain('core:DateAuthorisationFinancialStatementsForIssue');
    expect(seen(all['small-members'])).not.toContain('Draft');
  });
  it('adds up on every page', () => {
    for (const x of [bakery(), builders(), sleeper(), newcomer()]) for (const f of [x.now, x.before]) if (f) { const t = totals(f.amounts); expect(t.net).toBe(t.equity); expect((f.amounts.retained ?? 0) - f.opening + f.dividends).toBe(t.profit); }
  });
  it('shows shareholders and HMRC every account behind the profit, and never the public', () => {
    for (const [name, page] of Object.entries(all)) expect(seen(page).includes('Detailed profit and loss account'), name).toBe(!/public|with-profit|dormant/.test(name));
    const page = seen(all['small-members']);
    expect(page).toMatch(/Detailed profit and loss account.*Turnover.*Sales.*Services.*Direct costs.*Gross profit.*Overheads.*Rent.*Profit before tax 155,326/); expect(page).toContain('This page isn\'t part of the accounts the law asks for.');
  });
  it('makes those accounts come to the profit that was signed', () => {
    for (const x of [bakery(), builders(), sleeper(), newcomer()]) for (const f of [x.now, x.before]) if (f) {
      const all = f.detail!.reduce((t, d) => t + (['turnover', 'other_income', 'interest_in'].includes(d.heading) ? d.amount : ['tax', 'tax_later'].includes(d.heading) ? 0 : -d.amount), 0);
      expect(all).toBe(totals(f.amounts).before);
    }
  });
  it('has a name from the dictionary for every income and cost in a new set of books', () => {
    for (const [code, name, type, fs_line, control, ct, heading] of CHART) if (type === 'income' || type === 'expense') {
      const h = headingOf({ code, type, fs_line, control: control ?? null, ct_treatment: ct ?? 'allowable', heading: heading ?? null });
      if (h !== 'tax' && h !== 'tax_later') expect(dictionary.names[tagOf({ id: code, code, name, heading: h, control: control ?? null, amount: 1 }).name], `${code} ${name}`).toBeTruthy();
    }
  });
  it('tags as many accounts with one name as the dictionary has room for, and still shows the rest', () => {
    const x = bakery(), one = x.now.detail!.find((d) => d.heading === 'overheads')!, more: Detail[] = Array.from({ length: 45 }, (_, i) => ({ ...one, id: `x${i}`, code: `76${i + 10}`, name: `Sundry ${i + 1}`, amount: i + 1 }));
    const page = accountsPage({ ...x, before: null, now: { ...x.now, detail: more } }, 'members'), said = read(page).filter((s) => s.name === 'dpl:OtherOperationalAdministrationCosts');
    expect(new Set(said.map((s) => s.split['dpl:DetailedAnalysisDimension'])).size).toBe(40); expect(seen(page)).toMatch(/Sundry 45 \(45\)/);
  });
  it('keeps the tax note in step with the profit and loss account', () => {
    const x = builders(), page = seen(accountsPage({ ...x, told: { ...x.told, small: { ...x.told.small!, tax: { ...x.told.small!.tax!, steps: [] } } } } as AccountsIn, 'members'));
    // 25% of £155,326 is £38,832, and £38,153 was charged. What isn't explained is shown rather than hidden.
    expect(page).toMatch(/Tax on that at the rate above 38,832 27,362 Other differences and rounding \(679\)/);
  });
});
