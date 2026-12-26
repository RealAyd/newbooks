import { Ctx, UserError, hasModule, inTx } from '../context';
import { serverHeaders } from '../connect/hmrc';
import { type Link, links, tendLinks } from '../connect/links';
import type { ServiceKey } from '../connect/services';
import { tendAccounts } from './accounts-filing';
import { fetchFeeds } from './feeds';
import { chase } from './online';
import { followPayments } from './paying';
import { tendRates } from './currencies';
import { tidySource } from './sources';
import { nextVatPeriod } from './tax';
import { askAfter, askHmrc, atHmrc, remindVat, vatFilings, vrnOf } from './vat-filing';
import { daysBetween } from '@/lib/dates';

/** What each connected service is asked once a day, when nobody is there. */
const DAILY: Partial<Record<ServiceKey, (ctx: Ctx, l: Link) => Promise<void>>> = {
  async hmrc_vat(ctx, l) {
    if (l.account !== vrnOf(ctx.org)) return;
    const a = atHmrc(l), open = [...(await vatFilings(ctx))].filter(([, f]) => f.status === 'sending' || f.status === 'unknown'), due = a?.periods.some((p) => p.status === 'O' && p.end < ctx.today);
    if (!open.length && !due && a && daysBetween(a.day, ctx.today) < 7) return;
    const headers = await serverHeaders(ctx);
    for (const [id] of open) await askAfter(ctx, id, headers);
    await askHmrc(ctx, headers);
  },
  // Accounts that Companies House took are examined afterwards, sometimes for days.
  companies_house: (ctx) => tendAccounts(ctx),
  // Each bank's new lines, once a morning. A bank lets an account be read only a few times a day when nobody is there.
  bank_feed: async (ctx, l) => { await fetchFeeds(ctx, { link: l.id }); },
  // What happened at Stripe since yesterday, which is read like a bank's statement.
  stripe: async (ctx, l) => { await fetchFeeds(ctx, { link: l.id }); },
  // Xero is only wanted while somebody moves in. An agreement that nothing is read through any more is ended.
  xero: (ctx, l) => tidySource(ctx, l),
};
/** The part of the daily round that needs other services. One that can't be reached never stops the others, and is tried again the next day. */
export async function askAround(ctx: Ctx): Promise<void> {
  for (const l of await links(ctx)) {
    const ask = DAILY[l.service];
    if (l.status !== 'on' || !ask) continue;
    try { await ask(ctx, l); } catch (e) {
      if (!(e instanceof UserError)) console.error(`The daily check of ${l.service} failed for organisation ${ctx.org.id}`, e);
      await ctx.db.q("update connections set problem = $3 where org_id = $1 and id = $2 and status = 'on'", [ctx.org.id, l.id, e instanceof UserError ? e.message : 'The last daily check didn\'t work. NewBooks tries again tomorrow.']);
    }
  }
  if (hasModule(ctx.org, 'payables')) await followPayments(ctx);
  await tendLinks(ctx);
  await chase(ctx);
  await tendRates(ctx);
  const next = ctx.org.vat_number ? await nextVatPeriod(ctx) : null;
  await inTx(ctx, (c) => remindVat(c, next));
}
