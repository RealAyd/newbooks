import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { call, fakeClaude, reply, say, withAi } from './claude';
import { World, world } from './world';
import { ask, suggestions, turns } from '@/server/assistant';
import { unsupported } from '@/server/assistant/check';
import { claimed, topicOf, when } from '@/server/assistant/understand';
import { decideJournal, submitJournal } from '@/server/domain/ledger';
import { captureInvoice } from '@/server/domain/payables';
import type { Found } from '@/server/assistant';

const BILL = { taxCode: 'S' as const, qty: 1 };
let w: World;
beforeAll(async () => {
  w = await world({ today: '2026-10-14' });
  for (const [m, pence] of [['07', 150_000], ['08', 150_000], ['09', 210_000]] as const) {
    const j = await submitJournal(w.as('accountant'), { date: `2026-${m}-20`, description: 'Licences', lines: [{ accountId: w.acc('7110'), departmentId: w.dept('IT'), debit: pence }, { accountId: w.acc('2120'), credit: pence }] });
    await decideJournal(w.as('manager'), j.id, true, '');
  }
  await captureInvoice(w.as('assistant'), { supplierId: w.supplier.clean, supplierRef: 'CL-77', invoiceDate: '2026-09-03', departmentId: w.dept('OPS'), lines: [{ ...BILL, description: 'Deep clean of the canteen', unitPrice: 42_000, accountId: w.acc('7040') }] });
});
afterAll(() => w.db.close());

describe('reading a question without AI', () => {
  const c = () => w.as('manager');
  it('works out the dates people mean', () => {
    expect(when(c(), 'last year')).toMatchObject({ from: '2025-04-01', to: '2026-03-31' });
    expect(when(c(), 'this month', true)).toMatchObject({ from: '2026-09-01', to: '2026-09-30', note: expect.stringContaining('October 2026 hasn\'t finished') });
    expect(when(c(), 'this month')).toMatchObject({ from: '2026-10-01', to: '2026-10-14' });
    expect(when(c(), 'in November')).toEqual({ from: '2025-11-01', to: '2025-11-30' });
    expect(when(c(), 'between 1 April and 30 June 2026')).toEqual({ from: '2026-04-01', to: '2026-06-30' });
    expect(when(c(), 'since 5 May')).toEqual({ from: '2026-05-05', to: '2026-10-14' });
    expect(when(c(), 'for 2025/26')).toEqual({ from: '2025-04-01', to: '2026-03-31' });
    expect(when(c(), 'from July to September')).toEqual({ from: '2026-07-01', to: '2026-09-30' });
    expect(when(c(), 'last quarter')).toMatchObject({ from: '2026-07-01', to: '2026-09-30' });
    expect(when(c(), 'may I see the invoices')).toBeNull(); expect(when(c(), 'who owes us money')).toBeNull();
  });
  it('separates the subject and the figure from the question', () => {
    expect(topicOf('Find all invoices for plywood between 1 October and 30 November 2026')).toBe('plywood');
    expect([claimed('£48,000 above budget'), claimed('about £31k worse'), claimed('£1.2m'), claimed('in 2026')]).toEqual([4_800_000, 3_100_000, 120_000_000, null]);
  });
  it('corrects a wrong figure in the question, from the real transactions', async () => {
    const t = await ask(c(), 'Why is spending £48,000 above budget this month?');
    expect(t.engine).toBe('rules'); expect(t.answer.text).toMatch(/^The difference is £[\d,.]+, not £48,000\./); expect(t.answer.found[0].more!.href).toBe('/reports/budget-variance?from=2026-09-01&to=2026-09-30');
    expect(t.answer.found[0].basis.join(' ')).toContain('latest whole month');
  });
  it('finds invoices by the account they were coded to, not only by their words', async () => {
    const t = await ask(c(), 'Find every invoice about cleaning this year');
    expect(t.answer.found[0].result!.rows.map((r) => [r.cells.ref, r.cells.net])).toEqual([['CL-77', 42_000]]); expect(t.answer.found[0].result!.rows[0].href).toMatch(/^\/payables\//);
    expect((await ask(c(), 'Find every invoice about helicopters')).answer.text).toContain('No purchase invoices about helicopters were found');
  });
  it('explains a balance, and says where an invoice has got to', async () => {
    const m = await ask(c(), 'Explain the movement in the accruals account');
    expect(m.answer.text).toContain('Accruals went from £3,000.00 to £5,100.00, up £2,100.00');
    const s = await ask(c(), 'Where is CL-77?'); expect(s.answer.found[0].links![0].href).toMatch(/^\/trail\/ap_invoice\//);
  });
  it('says so when it doesn\'t understand, and when a detail is missing', async () => {
    expect((await ask(c(), 'Tell me a joke')).answer).toMatchObject({ found: [], text: expect.stringContaining('didn\'t match') });
    expect((await ask(c(), 'Explain the movement')).answer.text).toContain('Say which account');
  });
  it('keeps to what each person may see', async () => {
    await expect(ask(w.as('staff'), 'Who owes us money?')).rejects.toThrow(/role/);
    expect(suggestions(w.as('assistant'))).not.toContain('Retrieve the documentation requested by the auditors'); expect(suggestions(w.as('auditor'))).toContain('Retrieve the documentation requested by the auditors');
    expect((await turns(w.as('ceo'))).length).toBe(0); expect((await turns(c())).length).toBeGreaterThan(4);
  });
});

describe('checking the figures in an answer', () => {
  const found: Found[] = [{ title: 'Spending', covers: '', said: 'Spending was £53,094.87 over budget.', basis: [], result: { cols: [{ key: 'v', label: 'Amount', kind: 'money' }, { key: 'p', label: 'Change', kind: 'pct' }], rows: [{ cells: { v: -2_000_000, p: 17.18 } }], total: { v: 1_234_567 } } }];
  it.each(['£53,094.87', '£53,095', '£53,094', '£53.1k', '£53,000', '£20,000', '£12,345.67', '17%', '17.2 per cent'])('accepts %s, which the records show', (x) => expect(unsupported(`It was ${x} here.`, found)).toEqual([]));
  it.each(['£50,000', '£48,000', '£53,994.87', '£12,945.67', '£530,949', '25%'])('questions %s, which they don\'t', (x) => expect(unsupported(`It was ${x} here.`, found)).toEqual([x]));
  it('accepts a figure the person gave', () => expect(unsupported('You said £48,000.', found, 'Is it £48,000?')).toEqual([]));
});

describe('asking Claude', () => {
  const on = (role: string) => withAi(w.as(role));
  let f: Awaited<ReturnType<typeof fakeClaude>>;
  beforeAll(async () => { f = await fakeClaude(); });
  afterAll(() => f.stop());
  beforeEach(() => f.reset());

  it('lets Claude choose the report, gives it the calculated figures and checks its words', async () => {
    f.script = [call('run_report', { report: 'account-variance', account: 'Software licences', from: '2026-09-01', to: '2026-09-30' }), say('Software licences came to £2,100.00 in September [1]. That is £600 over budget. If it goes on, the year will cost £25,200 more.')];
    const steps: string[] = [], t = await ask(on('manager'), 'What happened with software?', (s) => steps.push(s));
    expect(t.engine).toBe('claude'); expect(steps).toEqual(['Working out what to look up', 'Reading the report "Why one account differs from budget"']);
    // The extrapolation is Claude's own arithmetic, so it is held up for checking. The other two come from the records.
    expect(t.answer.unsupported).toEqual(['£25,200']); expect(t.answer.found[0].result!.total!.amount).toBe(210_000);
    const [first, second] = f.sent;
    expect(f.heads[0].url).toContain('/v1/messages'); expect(f.heads[0]['anthropic-beta']).toContain('server-side-fallback-2026-07-01');
    expect(first).toMatchObject({ model: 'claude-opus-5-6', fallbacks: 'default', output_config: { effort: 'medium' } });
    for (const k of ['thread', 'temperature', 'thinking', 'tool_choice']) expect(first).not.toHaveProperty(k);
    expect(first.messages.at(-1).content).toContain('The latest finished month is September 2026');
    const result = second.messages.at(-1).content[0]; expect(result).toMatchObject({ type: 'tool_result', tool_use_id: 'toolu_1' }); expect(JSON.stringify(result.content)).toContain('Source 1'); expect(JSON.stringify(result.content)).toContain('£2,100.00');
  });
  it('offers only the lookups the person is allowed', async () => {
    f.script = [say('Nothing to add.'), say('Nothing to add.')];
    await ask(on('assistant'), 'Hello'); await ask(on('auditor'), 'Hello');
    const names = f.sent.map((b) => b.tools.map((x: any) => x.name)); expect(names[0]).not.toContain('audit_requests'); expect(names[1]).toContain('audit_requests');
    expect(f.sent[0].system).not.toContain('audit-trail:'); expect(f.sent[1].system).toContain('audit-trail:');
  });
  it('tells Claude about a mistake it can fix, without the details of a fault', async () => {
    f.script = [call('run_report', { report: 'account-movement', account: 'unicorns' }), say('There is no such account.')];
    await ask(on('manager'), 'Unicorn account?');
    expect(f.sent[1].messages.at(-1).content[0]).toMatchObject({ is_error: true }); expect(JSON.stringify(f.sent[1].messages.at(-1).content[0])).toContain('No account is called');
  });
  it('answers by rules, and says why, when Claude declines or can\'t be used', async () => {
    f.script = [() => reply([], 'refusal')];
    expect(await ask(on('manager'), 'Who owes us money?')).toMatchObject({ engine: 'rules', answer: { note: expect.stringContaining('Claude declined'), text: 'No customer owes anything.' } });
    f.script = [() => ({ status: 401, body: { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } } })];
    expect((await ask(on('manager'), 'Who owes us money?')).answer.note).toContain('Claude refused this server\'s key or sign-in');
  });
  it('can use a sign-in instead of a key, but only one the server names', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'nb-ant-')), put = async (name: string, o: object) => { await mkdir(path.dirname(path.join(dir, name)), { mode: 0o700 }); await writeFile(path.join(dir, name), JSON.stringify(o), { mode: 0o600 }); };
    await put('configs/default.json', { version: '1.0', authentication: { type: 'user_oauth' } });
    await put('credentials/default.json', { version: '1.0', type: 'oauth_token', access_token: 'test-sign-in', expires_at: Math.floor(Date.now() / 1000) + 3600 });
    // The empty key is what copying .env.example leaves behind.
    vi.stubEnv('ANTHROPIC_API_KEY', ''); vi.stubEnv('ANTHROPIC_CONFIG_DIR', dir);
    try {
      expect((await ask(on('manager'), 'Who owes us money?')).engine).toBe('rules'); expect(f.sent).toEqual([]);
      vi.stubEnv('ANTHROPIC_PROFILE', 'default'); f.script = [say('Nobody does.')];
      expect((await ask(on('manager'), 'Who owes us money?')).engine).toBe('claude'); expect(f.heads.at(-1).authorization).toBe('Bearer test-sign-in');
      vi.stubEnv('ANTHROPIC_PROFILE', 'nobody'); const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      expect(await ask(on('manager'), 'Who owes us money?')).toMatchObject({ engine: 'rules', answer: { note: expect.stringContaining('Claude could not answer') } });
      expect(log.mock.calls.flat().join(' ')).toContain('ANTHROPIC_PROFILE names the profile "nobody"'); log.mockRestore();
    } finally { vi.unstubAllEnvs(); await rm(dir, { recursive: true }); }
  });
  it('remembers the last few questions as plain words', async () => {
    f.script = [say('It was fine.')]; await ask(on('ceo'), 'How was September?');
    f.script = [say('It was finer.')]; await ask(on('ceo'), 'And August?');
    expect(f.sent.at(-1).messages.slice(0, 2)).toEqual([{ role: 'user', content: 'How was September?' }, { role: 'assistant', content: 'It was fine.' }]);
  });
  it('sends nothing at all until the organisation turns AI on', async () => {
    expect((await ask(w.as('manager'), 'Who owes us money?')).engine).toBe('rules'); expect(f.sent).toEqual([]);
  });
});
