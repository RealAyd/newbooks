'use server';
import { act, type Said } from '@/server/act';
import { UserError, need } from '@/server/context';
import { type Online, chase, isLost, sayHad, wasRefused } from '@/server/domain/online';
import { findOut, sendNotice, sendReports, toldElsewhere } from '@/server/domain/paye-filing';
import { LATE, type Late } from '@/server/payroll/rti';
import { upper } from '@/lib/words';
import { oneOf } from '@/lib/pick';

// A password is used exactly as it was typed.
const signIn = (f: FormData) => ({ user: String(f.get('hmrc_user') ?? ''), password: String(f.get('hmrc_password') ?? '') });
const some = (fs: Online[]): string => (fs.length === 1 ? `the ${fs[0].title}` : `${fs.length} reports`);
/** What came of whatever was sent. Anything that went wrong comes first. */
function came(fs: Online[], stopped: string | null = null): string | { wrong: string } {
  const good = fs.filter((f) => f.status === 'accepted'), later = fs.filter((f) => (f.status === 'waiting' || f.status === 'sending') && !isLost(f)), bad = fs.filter(wasRefused), lost = fs.filter(isLost);
  const well = [good.length && `HMRC has accepted ${some(good)}.`, later.length && `HMRC has taken ${some(later)}, and hasn't answered yet. NewBooks goes on asking.`].filter((x): x is string => !!x);
  const wrong = [...bad.map((f) => `${upper(f.title)}: ${f.problem}`), ...(stopped ? [stopped] : lost.length ? [`It isn't known yet whether HMRC has ${some(lost)}. ${lost[0].problem ?? ''}`.trim()] : [])];
  return wrong.length ? { wrong: [...wrong, ...well].join(' ') } : well.join(' ');
}
export async function sendDue(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const late = Object.fromEntries([...f.keys()].filter((k) => k.startsWith('late_')).map((k): [string, Late | null] => { const x = oneOf(LATE, v.text(k)); return [k.slice(5), x && x !== 'H' ? x : null]; }));
    const r = await sendReports(c, { ...signIn(f), late });
    if (!r.filings.length && !r.stopped) throw new UserError('Nothing can go yet. Put right what is listed first.');
    return came(r.filings, r.stopped);
  });
}
export async function whatArrived(f: FormData): Promise<Said> {
  return act(f, async (c) => { const fs = await findOut(c, signIn(f)), never = fs.filter((x) => x.status === 'refused' && !wasRefused(x)), said = came(fs.filter((x) => !never.includes(x))); return never.length ? `${upper(some(never))} never reached HMRC, so ${never.length === 1 ? 'it is' : 'they are'} ready to send again.${typeof said === 'string' && said ? ` ${said}` : ''}` : said || 'Nothing is waiting to be found.'; });
}
/** Asks once more for answers, for a page that is open. */
export async function look(f: FormData): Promise<Said> { return act(f, async (c) => { need(c, 'payroll.view'); await chase(c, null, 3); return 'Asked again.'; }); }
export async function settle(f: FormData): Promise<Said> { return act(f, async (c, v) => { const had = v.text('had') === 'yes'; await sayHad(c, v.id(), had); return had ? 'Recorded that HMRC has it.' : 'Recorded. It is ready to send again.'; }); }
export async function elsewhere(f: FormData): Promise<Said> { return act(f, async (c, v) => { const n = await toldElsewhere(c, v.all('key')); return `Recorded that HMRC has ${n === 1 ? 'it' : `these ${n}`}.`; }); }
export async function nobody(f: FormData): Promise<Said> { return act(f, async (c, v) => came([await sendNotice(c, { ...signIn(f), months: v.number('months', 'How many months') })])); }
export async function ceased(f: FormData): Promise<Said> { return act(f, async (c, v) => came([await sendNotice(c, { ...signIn(f), ceased: v.day('on', 'The day you stopped') })])); }
