'use server';
import { act, type Said } from '@/server/act';
import { UserError } from '@/server/context';
import { returnElsewhere, sendReturn } from '@/server/domain/ct-filing';
import { type TaxQuestions, finalReturn, returnRow, saveAdjustments, saveGear, saveOutside, saveTaxQuestions, taxReturn, undoFinal } from '@/server/domain/ct-return';
import { type Online, chase, findLost, isLost, online, sayHad, signInFor, wasRefused } from '@/server/domain/online';
import { type Extra, type Kind, type Lent, isKind } from '@/server/filing/computation';
import { parseMoney } from '@/lib/money';
import { upper } from '@/lib/words';

const whole = (typed: string | undefined, label: string): number => {
  const s = (typed ?? '').replace(/[£,\s]/g, '');
  if (!s) return 0;
  const n = Number(s);
  if (!Number.isInteger(n) || n < 0) throw new UserError(`${label} needs a whole number of pounds, or nothing.`);
  return n;
};
// A password is used exactly as it was typed.
const signIn = (f: FormData) => ({ user: String(f.get('hmrc_user') ?? ''), password: String(f.get('hmrc_password') ?? '') });
/** What came of something that was sent, in a sentence. */
function came(f: Online): string | { wrong: string } {
  if (f.status === 'accepted') return `HMRC has accepted the ${f.title}.`;
  if (wasRefused(f) || f.status === 'refused') return { wrong: `${upper(f.title)}: ${f.problem}` };
  if (isLost(f)) return { wrong: `It isn't known yet whether HMRC has the ${f.title}. ${f.problem ?? ''}`.trim() };
  return `HMRC has taken the ${f.title}, and hasn't answered yet. NewBooks goes on asking.`;
}

/** What each account is for tax, and amounts that aren't a whole account. Only what differs from what NewBooks took it for is kept. */
export async function adjust(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const id = v.id(), { mine } = await taxReturn(c, id), kinds: Record<string, { kind: Kind; why: string }> = {};
    for (const a of mine.accounts) { const k = v.text(`kind_${a.id}`), why = v.text(`why_${a.id}`); if (isKind(k) && (k !== a.usual || why)) kinds[a.id] = { kind: k, why }; }
    const extras = v.rows('extras').filter((r) => r.label || r.amount).map((r): Extra => { if (!isKind(r.kind)) throw new UserError('Choose what each amount is.'); return { kind: r.kind, label: r.label, amount: whole(r.amount, 'Each amount'), ...(r.why && { why: r.why }), ...(r.first && { first: whole(r.first, 'The part from the first twelve months') }) }; });
    await saveAdjustments(c, id, { kinds, extras });
    return 'What is taxed and what can be deducted is saved.';
  });
}
export async function gear(f: FormData): Promise<Said> {
  return act(f, async (c) => { await saveGear(c, Object.fromEntries([...f.entries()].filter(([k, x]) => k.startsWith('plant_') && typeof x === 'string' && x).map(([k, x]) => [k.slice(6), String(x)]))); return 'What each piece of equipment is, is saved.'; });
}
export async function declare(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { if (!v.yes('agreed')) throw new UserError('Tick the box to say that the person named has made the declaration.'); await finalReturn(c, v.id(), { name: v.text('name'), as: v.text('as') }); return 'The return is declared and final. It stays exactly as it is now.'; });
}
export async function undeclare(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { await undoFinal(c, v.id(), v.text('why')); return 'The return is a draft again.'; });
}
export async function send(f: FormData): Promise<Said> {
  return act(f, async (c, v) => came(await sendReturn(c, v.id(), signIn(f))));
}
export async function elsewhere(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { await returnElsewhere(c, v.id()); return 'Recorded that it went to HMRC from other software.'; });
}
/** Somebody has asked HMRC themselves whether it has a return whose answer never came. */
export async function had(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const yes = v.text('had') === 'yes'; await sayHad(c, v.id('filing'), yes); return yes ? 'Recorded that HMRC has it.' : 'Recorded that HMRC doesn\'t have it. It can be sent again.'; });
}
/** Asks HMRC what became of a return, with a sign-in when the first answer was lost. */
export async function ask(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const id = v.id('filing'), was = await online(c, id);
    if (was.kind !== 'ct') throw new UserError('That was not found.');
    if (isLost(was)) await findLost(c, signInFor(c, signIn(f)), 'ct');
    await chase(c, [id], 10);
    return came(await online(c, id));
  });
}
const money = (typed: string, label: string): number => { if (!typed) return 0; const p = parseMoney(typed); if (p === null || p < 0) throw new UserError(`${label} needs an amount like 1,250.00.`); return p; };
export async function questions(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const id = v.id(), row = await returnRow(c, id), was = row.answers, n = (k: string, label: string) => whole(v.text(k), label), paidBack = v.rows('back');
    const lent = v.rows('lent').filter((r) => r.name || r.owed).map((r): Lent => ({ name: r.name, owed: whole(r.owed, 'What was still owed of each loan'), early: whole(r.early, 'The part lent before 6 April 2026'),
      back: paidBack.filter((b) => b.name === r.name && (b.amount || b.on)).map((b) => ({ on: b.on, amount: whole(b.amount, 'What was paid back'), how: b.how === 'released' ? 'released' as const : 'repaid' as const })) }));
    const stray = paidBack.find((b) => (b.amount || b.on) && !lent.some((l) => l.name === b.name));
    if (stray) throw new UserError('Each amount paid back has to be for somebody in the list of loans, with their name written the same way.');
    const typed = f.has('pool_main'), bank = v.text('bank_sort') || v.text('bank_account') || v.text('bank_name') ? { bank: v.text('bank_name'), sort: v.text('bank_sort'), account: v.text('bank_account'), name: v.text('bank_holder') } : null;
    const x: TaxQuestions = {
      associated: n('associated', 'The number of other companies'), others: n('others', 'What the other companies have claimed'), holding: v.yes('holding'), instalments: v.text('instalments') === 'yes' ? true : v.text('instalments') === 'no' ? false : null, use_loss: v.yes('use_loss'),
      pools: typed ? { main: n('pool_main', 'The main pool'), special: n('pool_special', 'The special rate pool') } : was.pools, losses: typed ? { early: n('loss_early', 'Losses from before April 2017'), later: n('loss_later', 'Losses since April 2017') } : was.losses,
      lent, owing: n('owing', 'What owners owed the company'), paid: money(v.text('paid'), 'The corporation tax already paid'), note: v.text('note'), bank,
    };
    await saveTaxQuestions(c, id, x);
    return { go: `/yearly/tax/${id}`, said: 'The answers are saved.' };
  });
}
export async function outside(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const here = v.text('where') === 'here'; await saveOutside(c, v.id(), here ? null : money(v.text('tax'), 'The tax the return comes to')); return here ? 'NewBooks makes this return.' : 'This return is made with other software. NewBooks only puts its tax in the accounts.'; });
}
