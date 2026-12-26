'use server';
import { act, type Said } from '@/server/act';
import { carryBankOn, connectBank, connectCards, fetchFeeds, lookAt, placeFeed, stopBank, stopCards, unplaceFeed } from '@/server/domain/feeds';
import { whereFrom } from '@/server/visitor';
import { showDate } from '@/lib/dates';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export async function connect(f: FormData): Promise<Said> { return act(f, async (c) => ({ leave: await connectBank(c) })); }
export async function place(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const none = v.text('to') === 'none';
    await placeFeed(c, v.id('feed', 'the account'), none ? 'none' : { bankId: v.id('to', 'a bank account'), from: v.day('from', 'The day to start from') }, await whereFrom());
    return none ? 'That account is left alone.' : 'Its lines now come by themselves. Whatever the bank had since that day is on the statement.';
  });
}
export async function unplace(f: FormData): Promise<Said> { return act(f, async (c, v) => { await unplaceFeed(c, v.id('feed', 'the account')); return 'Nothing more comes from that account. The lines that came stay.'; }); }
/** Somebody wants the latest lines now, for one bank account or all of them. */
export async function fetchNow(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const bank = v.idOrNone('bank'), r = await fetchFeeds(c, bank ? { bank } : {}, await whereFrom()), left = r.added - r.matched;
    if (r.problem && !r.added) return { wrong: r.problem };
    return r.added ? `${plural(r.added, 'line')} came from the bank and ${r.matched} ${r.matched === 1 ? 'was' : 'were'} matched.${left ? ` ${plural(left, 'line needs', 'lines need')} explaining.` : ''}` : 'Nothing new at the bank.';
  });
}
/** Somebody has read what is shared and said that it may go on. */
export async function allow(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const r = await carryBankOn(c, v.id(), await whereFrom());
    return r.state === 'go' ? { leave: r.to } : { go: '/banking/feeds', said: `The bank may go on sharing${r.ends ? ` until ${showDate(r.ends)}` : ''}.` };
  });
}
export async function stop(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const r = await stopBank(c, v.id());
    return { go: '/banking/feeds', said: `${r.name} no longer shares anything with NewBooks. The lines that came stay.${r.told ? '' : ' The provider couldn\'t be told just now, so its permission runs out by itself.'}` };
  });
}
/** Asks the bank again which accounts it shares, for when it has a new one or the first look didn't work. */
export async function look(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const b = await lookAt(c, v.id(), await whereFrom()); return `${b.link.name} shares ${plural(b.feeds.length, 'account')}.`; });
}
/** Connects Stripe with a key that somebody made there, which can only read. */
export async function cards(f: FormData): Promise<Said> {
  return act(f, async (c, v) => connectCards(c, { key: v.need('key', 'The key from Stripe'), payoutsTo: v.idOrNone('to'), from: v.day('from', 'The first day to bring in') }));
}
export async function noCards(f: FormData): Promise<Said> {
  return act(f, async (c) => { await stopCards(c); return 'Stopped, and NewBooks has forgotten the key. Delete the key at Stripe as well, so that it is worth nothing anywhere. What came stays.'; });
}
