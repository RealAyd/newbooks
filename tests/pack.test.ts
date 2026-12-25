import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { World, world } from './world';
import { unzip } from './unzip';
import { pack, packPeriods, packTaken, saveNote } from '@/server/reports/pack';
import { asPowerPoint, asWorkbook, niceStep } from '@/server/reports/slides';
import { decideJournal, submitJournal } from '@/server/domain/ledger';
import { createSale } from '@/server/domain/receivables';
import { statements } from '@/server/reports/accounts';
import { sum } from '@/lib/money';

describe('management pack', () => {
  let w: World;
  beforeAll(async () => {
    // An ampersand and an angle bracket in the name, because real company names have them.
    w = await world({ name: 'Finch & Sons <UK> Ltd', today: '2026-10-14' });
    const cost = async (date: string, code: string, pence: number, what: string) => {
      const j = await submitJournal(w.as('accountant'), { date, description: what, lines: [{ accountId: w.acc(code), departmentId: w.dept('IT'), debit: pence }, { accountId: w.acc('2120'), credit: pence }] });
      await decideJournal(w.as('manager'), j.id, true, '');
    };
    for (const m of ['07', '08', '09']) await cost(`2026-${m}-20`, '7110', m === '09' ? 210_000 : 150_000, 'Licences');
    await cost('2026-09-25', '7210', 45_000, 'Client dinner');
    await createSale(w.as('assistant'), { kind: 'invoice', customerId: w.customer.harbour, date: '2026-09-02', lines: [{ description: 'Survey', qty: 1, unitPrice: 800_000, taxCode: 'S', accountId: w.acc('4000'), departmentId: w.dept('OPS') }] });
  });
  afterAll(() => w.db.close());

  it('covers the latest finished month and agrees with the statements', async () => {
    const p = await pack(w.as('manager')), s = await statements(w.as('manager'), '2026-09-01', '2026-09-30');
    expect([p.period.name, p.latest]).toEqual(['September 2026', true]);
    expect(p.draft).toMatch(/^Draft\. September 2026 is still open/);
    expect(s.actual.operating).toBe(800_000 - 210_000 - 45_000);
    expect(p.sections[0].headline).toBe('September made an operating profit of £5,450, against a budgeted loss of £4,300');
    const total = p.sections.find((x) => x.id === 'profit')!.table!.rows.find((r) => r.cells.name === 'Operating profit')!;
    expect([total.cells.actual, total.cells.budget, total.cells.diff]).toEqual([545_000, -430_000, 975_000]);
    const why = p.sections.find((x) => x.id === 'reasons')!.table!;
    expect(why.total!.effect).toBe(975_000);
    // Each account's own reasons add up to that account, and the chart adds up to the whole difference.
    let account = 0, left = 0;
    for (const r of why.rows) { if (r.style === 'sub') { expect(left).toBe(0); account = r.cells.effect as number; left = account; } else left -= r.cells.effect as number; }
    expect(left).toBe(0);
    expect(sum(p.sections.find((x) => x.id === 'reasons')!.chart!.series[0].values, (v) => v)).toBe(975_000);
  });
  it('leaves out anything that looks ahead when an older month is chosen', async () => {
    const months = await packPeriods(w.as('manager'));
    expect(months.map((m) => m.name)).toEqual(['September 2026', 'August 2026', 'July 2026']);
    const old = await pack(w.as('manager'), months[1].id);
    expect(old.sections.map((s) => s.id)).not.toEqual(expect.arrayContaining(['cash']));
    expect(old.sections.some((s) => ['cash', 'outlook', 'decisions'].includes(s.id))).toBe(false);
    const [{ id }] = await w.db.q("select id from periods where org_id = $1 and start_date = '2026-10-01'", [w.org.id]);
    await expect(pack(w.as('manager'), id)).rejects.toThrow(/hasn't finished/);
    await expect(pack(w.as('staff'))).rejects.toThrow(/role/);
  });
  it('keeps people\'s notes, and lets only those who prepare the pack write them', async () => {
    const [m] = await packPeriods(w.as('manager'));
    await expect(saveNote(w.as('assistant'), m.id, 'summary', 'Hello')).rejects.toThrow(/role/);
    await saveNote(w.as('accountant'), m.id, 'summary', 'The dinner was a one-off & will not repeat.');
    expect((await pack(w.as('ceo'))).sections[0]).toMatchObject({ note: 'The dinner was a one-off & will not repeat.', noteBy: 'accountant' });
    await saveNote(w.as('manager'), m.id, 'profit', '  '); expect((await pack(w.as('ceo'))).sections[1].note).toBe('');
  });
  it('makes a PowerPoint file with real charts that opens whatever the company is called', async () => {
    const p = await pack(w.as('manager')), parts = unzip(await asPowerPoint(p, 'https://books.example'));
    const names = [...parts.keys()], slides = names.filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n));
    expect(slides.length).toBeGreaterThanOrEqual(p.sections.length + 1);
    expect(names.filter((n) => /^ppt\/charts\/chart\d+\.xml$/.test(n)).length).toBe(p.sections.filter((s) => s.chart).length);
    for (const [n, data] of parts) if (/\.(xml|rels)$/.test(n)) {
      const t = data.toString('utf8');
      expect(t, n).not.toMatch(/&(?!(amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);)/i); expect(t, n).not.toContain('<UK>');
    }
    const text = slides.map((n) => parts.get(n)!.toString('utf8')).join('');
    expect(text).toContain('Finch &amp; Sons &lt;UK&gt; Ltd'); expect(text).toContain('The dinner was a one-off &amp; will not repeat.');
  });
  it('never cuts off the axis of a bar chart', async () => {
    const p = await pack(w.as('manager')), parts = unzip(await asPowerPoint(p));
    for (const [n, data] of parts) if (/^ppt\/charts\/chart\d+\.xml$/.test(n)) { const min = /<c:min val="(-?[\d.]+)"/.exec(data.toString('utf8')); expect(min, n).toBeTruthy(); expect(Number(min![1]), n).toBeLessThanOrEqual(0); }
    expect([niceStep(100), niceStep(37_000), niceStep(0)].every((x) => x > 0)).toBe(true); expect(niceStep(100)).toBe(20); expect(niceStep(37_000)).toBe(10_000);
  });
  it('makes a workbook of the schedules, and counts the time saved once a month', async () => {
    const c = w.as('manager'), p = await pack(c), book = unzip(await asWorkbook(c, p));
    expect(book.get('xl/workbook.xml')!.toString('utf8')).toContain('name="Profit and loss"');
    const words = book.get('xl/worksheets/sheet1.xml')!.toString('utf8');
    expect(words).toContain('The dinner was a one-off &amp; will not repeat.'); for (const s of p.sections) expect(words).toContain(`>${s.title}<`);
    expect([...book.keys()].filter((n) => n.startsWith('xl/worksheets/')).length).toBeGreaterThan(6);
    await packTaken(c, p.period, 'PowerPoint'); await packTaken(c, p.period, 'Excel');
    expect((await w.db.q("select count(*) as n from automation_log where org_id = $1 and kind = 'pack'", [w.org.id]))[0].n).toBe(1);
  });
});
