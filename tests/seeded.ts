import { expect } from 'vitest';
import { freshDb } from './world';
import { seed } from '@/server/seed';
import { ctxFor } from '@/server/org';
import { bankAccounts, reconcile } from '@/server/domain/banking';
import { controlChecks, closeChecks } from '@/server/domain/close';
import { balanceSheet, periodFor, trialBalance } from '@/server/domain/ledger';
import { addMonths, Day } from '@/lib/dates';
import { sum } from '@/lib/money';

/** The demonstration is loaded relative to today, so it has to obey every accounting rule whichever day that is. */
export async function checkSeed(day: Day): Promise<void> {
  const db = await freshDb();
  try {
    await seed(db, day);
    const orgs = await db.q('select id, name from organisations order by name');
    expect(orgs.map((o) => o.name)).toEqual(['Beacon Learning Trust', 'Calder & Finch Ltd', 'Hollin Bakery Ltd']);
    const [{ id: rowan }] = await db.q("select id from users where name = 'Rowan Pike'");
    for (const o of orgs) {
      const c = (await ctxFor(db, o.id, rowan, day))!;
      expect((await controlChecks(c, day)).filter((k) => k.difference), o.name).toEqual([]);
      expect(sum(await trialBalance(c, day), (a) => a.balance), o.name).toBe(0);
      expect((await balanceSheet(c, day)).balances, o.name).toBe(true);
      for (const b of await bankAccounts(c)) expect((await reconcile(c, b.id, day)).difference, `${o.name} ${b.name}`).toBe(0);
    }
    const late = await db.q("select summary from audit_log where at >= $1::date", [day]);
    expect(late, 'nothing is recorded as happening today or later').toEqual([]);
    expect((await db.q("select count(*) as n from messages where direction = 'out' and status in ('queued','failed')"))[0].n).toBe(0);

    const calder = orgs.find((o) => o.name.startsWith('Calder'))!;
    const [held] = await db.q("select i.hold_reason from ap_invoices i join suppliers s on s.id = i.supplier_id where i.org_id = $1 and i.status = 'on_hold' and s.name like 'Northlight%'", [calder.id]);
    expect(held.hold_reason).toBe('Invoiced for 10 x 27 inch monitor, 8 received.');
    const [reply] = await db.q("select body from messages where org_id = $1 and kind = 'enquiry_reply' and status = 'draft'", [calder.id]);
    expect(reply.body).toContain('8 received out of the 10 you have invoiced');
    // One month is left open and close to ready, so that there is a month end to finish.
    const c = (await ctxFor(db, calder.id, rowan, day))!, last = await periodFor(c, addMonths(day, -1)), before = await periodFor(c, addMonths(day, -2));
    expect([before.status, last.status]).toEqual(['closed', 'open']);
    expect((await closeChecks(c, last)).filter((k) => k.key.startsWith('control') || k.key === 'balance').every((k) => k.state === 'done')).toBe(true);
    const [bakery] = await db.q("select m.last_report->>'passed' as passed from migrations_in m join organisations o on o.id = m.org_id where o.name like 'Hollin%'");
    expect(bakery.passed).toBe('false');
  } finally { await db.close(); }
}
