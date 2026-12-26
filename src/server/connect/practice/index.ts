import type { Ctx } from '../../context';
import type { ServiceKey } from '../services';
import type { State } from './agree';
import { bankFeed } from './bank-feed';
import { bankPay } from './bank-pay';
import { companiesHouse } from './companies-house';
import { hmrcOnline } from './hmrc-online';
import { hmrcRates } from './hmrc-rates';
import { hmrcVat } from './hmrc-vat';
import { stripe } from './stripe';
import { xero } from './xero';

/**
 * Stand-ins for the services NewBooks connects to, made from what each service publishes about itself. The demonstration and trial
 * copies use them inside NewBooks, and the tests run the same ones behind a web server. Nothing sent to one goes anywhere.
 */
export interface StandIn {
  /** What this organisation would find there, worked out from its own records. */
  start(ctx: Ctx): Promise<State>;
  /** Answers one request, and changes what it remembers. */
  answer(req: Request, path: string, s: State, at: Date): Promise<Response>;
}
export const STAND_INS: Record<ServiceKey, StandIn> = { hmrc_vat: hmrcVat, hmrc_online: hmrcOnline, hmrc_ct: hmrcOnline, bank_feed: bankFeed, bank_pay: bankPay, companies_house: companiesHouse, xero, stripe, hmrc_rates: hmrcRates };

/** The day the organisation is on, at this moment's time, so that a demonstration held on an earlier or later day makes sense. */
const clock = (ctx: Ctx): Date => new Date(`${ctx.today}${new Date().toISOString().slice(10)}`);
export async function practise(ctx: Ctx, k: ServiceKey, req: Request): Promise<Response> {
  const s = STAND_INS[k], path = new URL(req.url).pathname.slice(k.length + 1), [had] = await ctx.db.q<{ state: State }>('select state from practice where org_id = $1 and service = $2', [ctx.org.id, k]), first = had ? null : await s.start(ctx);
  return ctx.db.tx(async (d) => {
    if (first) await d.q('insert into practice (org_id, service, state) values ($1,$2,$3) on conflict do nothing', [ctx.org.id, k, JSON.stringify(first)]);
    const [{ state }] = await d.q<{ state: State }>('select state from practice where org_id = $1 and service = $2 for update', [ctx.org.id, k]), r = await s.answer(req, path, state, clock(ctx));
    await d.q('update practice set state = $3 where org_id = $1 and service = $2', [ctx.org.id, k, JSON.stringify(state)]);
    return r;
  });
}

/** Changes what a practice copy remembers for an organisation, as if something had happened at the real service. For the demonstration and the practice bank's own page. */
export async function meanwhile<S extends State>(ctx: Ctx, k: ServiceKey, change: (s: S) => void): Promise<void> {
  const [had] = await ctx.db.q<{ state: State }>('select state from practice where org_id = $1 and service = $2', [ctx.org.id, k]), first = had ? null : await STAND_INS[k].start(ctx);
  await ctx.db.tx(async (d) => {
    if (first) await d.q('insert into practice (org_id, service, state) values ($1,$2,$3) on conflict do nothing', [ctx.org.id, k, JSON.stringify(first)]);
    const [{ state }] = await d.q<{ state: S }>('select state from practice where org_id = $1 and service = $2 for update', [ctx.org.id, k]);
    change(state);
    await d.q('update practice set state = $3 where org_id = $1 and service = $2', [ctx.org.id, k, JSON.stringify(state)]);
  });
}
/** What a practice copy remembers, to show. */
export async function remembered<S extends State>(ctx: Ctx, k: ServiceKey): Promise<S | null> {
  return (await ctx.db.q<{ state: S }>('select state from practice where org_id = $1 and service = $2', [ctx.org.id, k]))[0]?.state ?? null;
}
