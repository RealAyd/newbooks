import { cookies } from 'next/headers';
import { finish } from '@/server/connect/links';
import { afterAgreeing } from '@/server/domain/feeds';
import { backFromBank } from '@/server/domain/paying';
import { afterAgreeingSource } from '@/server/domain/sources';
import { whereFrom } from '@/server/visitor';
import { inWords } from '@/server/act';
import { SAID, signedIn } from '@/server/session';

/** Where people come back to after agreeing on another service's page. Whatever happened is said in a notice on the page they started from. */
export async function GET(req: Request): Promise<Response> {
  const c = await signedIn(), to = (location: string) => new Response(null, { status: 303, headers: { location, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
  if (!c) return to('/login');
  const say = async (text: string) => { (await cookies()).set(SAID, encodeURIComponent(text), { path: '/', maxAge: 30, sameSite: 'lax' }); };
  const paid = new URL(req.url).searchParams.get('payment_id');
  if (paid) try { const { runId, said } = await backFromBank(c, paid.slice(0, 100)); await say(said); return to(`/payables/runs/${runId}`); } catch (e) { await say(inWords(e)); return to('/payables/runs'); }
  try {
    const { link, back } = await finish(c, Object.fromEntries(new URL(req.url).searchParams));
    // A bank says which accounts it shares, and the ones NewBooks knows start coming straight away.
    // The organisations that Xero shares are asked for at once, so that a move with only one to read can go straight on.
    await say(link.service === 'bank_feed' ? await afterAgreeing(c, link.id, await whereFrom()) : link.service === 'xero' ? await afterAgreeingSource(c, link.id) : `Connected to ${link.name}.`);
    return to(back);
  }
  catch (e) { await say(inWords(e)); return to('/settings/connections'); }
}
