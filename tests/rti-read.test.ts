import { describe, expect, it } from 'vitest';
import { NOBODY, epsOf, fpsOf, good, person } from './hmrc/samples';
import { type Node, at, inner, readXml, write } from '@/server/connect/xml';
import { parseRows } from '@/lib/csv';
import { readReport, reportCsv } from '@/server/payroll/rti-read';

const inside = (envelope: string): Node => inner(at(readXml(envelope), 'Body'), '*')[0], report = (x: Node): Node => (at(x, 'FullPaymentSubmission') ?? at(x, 'EmployerPaymentSummary'))!;
const read = (envelope: string) => readReport(write(inside(envelope)).text);
/** Every element that holds words, with the way to it. */
const leaves = (n: Node, path = ''): { path: string; node: Node }[] => inner(n, '*').flatMap((k) => (inner(k, '*').length ? leaves(k, `${path}/${k.name}`) : [{ path: `${path}/${k.name}`, node: k }]));

describe('reading a payroll report back', () => {
  it('shows everything that HMRC is told', () => {
    const missed = new Set<string>(), seen = new Set<string>();
    for (const [name, xml] of Object.entries(good())) {
      const x = inside(xml), before = JSON.stringify(readReport(write(x).text));
      const differs = (path: string, change: () => () => void) => { const back = change(); if (JSON.stringify(readReport(write(x).text)) === before) missed.add(`${name}: ${path}`); back(); seen.add(path); };
      for (const { path, node } of leaves(report(x))) {
        const [was] = node.kids, v = String(was ?? '');
        // Something said with a plain yes is there or it isn't. Anything else could have been something else.
        differs(path, () => { node.kids = [/^-?\d+\.\d\d$/.test(v) ? '98765.43' : /^\d{4}-\d\d-\d\d$/.test(v) ? '2001-02-03' : /^\d+$/.test(v) ? '77' : v === 'yes' ? 'no' : 'Q']; const was2 = node.name; if (v === 'yes' && !['EmpAllceInd', 'MiscarriageNIRE'].includes(node.name)) node.name = 'Gone'; return () => { node.kids = [was]; node.name = was2; }; });
        for (const [k, a] of Object.entries(node.attrs)) differs(`${path}@${k}`, () => { delete node.attrs[k]; return () => { node.attrs[k] = a; }; });
      }
    }
    // Three of them only say that what is beside them is there.
    expect([...missed].filter((x) => !/\/(BecauseSchemeCeased|NoPaymentForPeriod|PayrollIdChangedIndicator)$/.test(x))).toEqual([]);
    expect(seen.size).toBeGreaterThan(100);
  });
  it('gives each person\'s figures as they are in the message', () => {
    const r = read(good()['fps-ordinary']);
    expect(r.people).toMatchObject([{ place: 1, number: 'EMP-101', name: 'Amira Khan', notes: [], taxable: 300_000, tax: 39_020, employee: 15_616, employer: 38_745, taxableYear: 2_700_000, taxYear: 351_180 }]);
    expect(r.facts).toEqual([{ label: 'PAYE reference', text: '123/AB456' }, { label: 'Accounts Office reference', text: '123PA00012345' }, { label: 'Tax year', text: '2026 to 2027' }]);
    const said = Object.fromEntries(r.people[0].groups.flatMap((g) => g.facts.map((f) => [f.label, f.text])));
    expect(said).toMatchObject({ Name: 'Amira Khan', 'National Insurance number': 'AB 12 34 56 C', Address: '12 High Street, Leeds, LS1 4AB', 'Date of birth': '14 Mar 1990', Sex: 'Female', Paid: 'Every month', 'Tax month': '9', 'Tax code': '1257L', 'Taxable pay': '£3,000.00', 'Hours in a usual week': '30 or more' });
  });
  it('adds the National Insurance of somebody whose letter changed', () => {
    expect(read(good()['fps-letters']).people.map((p) => [p.groups.filter((g) => g.title.startsWith('National')).map((g) => g.title.at(-1)).join(''), p.employee, p.employer])).toEqual([['BC', 15_616, 77_490], ['NEDK', 46_848, 154_980], ['JZHV', 62_464, 154_980]]);
  });
  it('says what is out of the ordinary about somebody', () => {
    const notes = (over: object) => read(fpsOf([person(over)])).people[0].notes;
    expect(notes({ starter: { on: '2026-12-01', statement: 'A', student: false, postgrad: false }, left: '2026-12-24' })).toEqual(['Started on 1 Dec 2026', 'Last day 24 Dec 2026']);
    expect(notes({ once: true, frequency: 'week', period: 38 })).toEqual(['Paid only once']);
    expect(notes({ oldNumber: 'OLD/7', strike: true })).toEqual(['Was number OLD/7', 'Was on strike']);
    expect(notes({ left: '2026-11-30', after: true, late: 'H', now: { ...NOBODY, taxable: 0, nonTax: 0, fromNet: 0 } })).toEqual(['Last day 30 Nov 2026', 'Paid after leaving', 'Corrects what HMRC has']);
  });
  it('says what a month\'s summary says', () => {
    expect(read(good()['eps-everything']).facts.map((f) => [f.label, f.text])).toEqual([['PAYE reference', '123/AB456'], ['Accounts Office reference', '123PA00012345'], ['Tax year', '2026 to 2027'], ['Employment Allowance', 'Claimed for this tax year'], ['Tax month the money reclaimed is for', '9'], ['Maternity pay reclaimed since 6 April', '£1,234.56'],
      ['Apprenticeship Levy since 6 April', '£0.00'], ['Tax month the levy is worked out to', '9'], ['Levy allowance for the year', '£7,500.50'], ['Stopped employing people on', '20 Dec 2026']]);
    expect(read(epsOf({ nobody: { from: '2026-11-06', to: '2026-12-05' } })).facts.at(-1)).toEqual({ label: 'Nobody was paid', text: '6 Nov 2026 to 5 Dec 2026' });
  });
  it('makes a spreadsheet with a row for each person and nothing left out', () => {
    for (const [name, xml] of Object.entries(good())) {
      const r = read(xml), [head, ...rows] = parseRows(reportCsv(r).replace(/^\uFEFF/, ''));
      expect(new Set(head).size, name).toBe(head.length);
      if (!r.people.length) { expect(rows.map((x) => x[0]), name).toEqual(r.facts.map((f) => f.label)); continue; }
      expect(head[0]).toBe('Name'); expect(rows, name).toHaveLength(r.people.length);
      r.people.forEach((p, i) => { const facts = p.groups.flatMap((g) => g.facts); expect(rows[i].filter((v) => v !== ''), `${name} ${p.name}`).toHaveLength(facts.length); for (const g of p.groups) for (const f of g.facts) expect(rows[i][head.indexOf(g.title.startsWith('National') ? `${g.title}: ${f.label}` : f.label)], `${name} ${f.label}`).toBe(f.amount === undefined ? f.text : String(f.amount / 100)); });
    }
  });
  it('won\'t read anything else', () => { expect(() => readReport('<IRenvelope><Other/></IRenvelope>')).toThrow('isn\'t a payroll report'); });
});
