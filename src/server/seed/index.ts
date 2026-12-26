import type { Db } from '../db/client';
import { Day, today as now } from '@/lib/dates';
import { calder } from './calder';
import { beacon, fernhill, hollin } from './beacon';
import type { People } from './story';

/**
 * The demonstration organisations. Everything goes through the real services, so the data obeys every rule
 * the product enforces. It runs in one transaction: if it stops half way, nothing is left behind.
 */
export async function seed(db: Db, today: Day = now()): Promise<void> {
  await db.tx(async (d) => {
    const people: People = new Map();
    await calder(d, today, people);
    await beacon(d, today, people);
    await hollin(d, today, people);
    await fernhill(d, today, people);
    // Nothing was really emailed, so nothing may be left waiting for a mail server that is connected later.
    await d.q("update messages set status = 'sent', sent_at = created_at + interval '1 minute' where direction = 'out' and status = 'queued'");
    await d.q("select set_config('newbooks.now', '', true)");
    // The story has already been brought up to today, so the daily round starts tomorrow.
    await d.q('update organisations set swept_at = now()');
  });
}
