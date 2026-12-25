'use server';
import { act, type Said } from '@/server/act';
import { UserError } from '@/server/context';
import { heard } from '@/server/core';
import { attach } from '@/server/domain/documents';
import { assessBursary, decideBursary, saveFund, withdrawBursary } from '@/server/domain/education';
import { parseMoney } from '@/lib/money';

export async function fund(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const id = v.idOrNone('id'); await saveFund(c, { code: v.need('code', 'Code'), name: v.need('name', 'Name'), restricted: v.text('kind') === 'restricted', purpose: v.maybe('purpose') ?? undefined }, id ?? undefined); return id ? 'Fund changed.' : 'Fund added.'; });
}
export async function assess(f: FormData): Promise<Said> {
  return act(f, async (c, v) => {
    const kind = v.text('category'), files = await v.files();
    if (kind !== 'vulnerable' && kind !== 'discretionary') throw new UserError('Choose which kind of bursary this is.');
    const needs = v.rows('needs').filter((r) => r.label || r.amount).map((r, i) => { const amount = parseMoney(r.amount ?? ''); if (amount === null) throw new UserError(`Cost ${i + 1} needs an amount like 180.00.`); return { what: r.label, amount }; });
    const id = await assessBursary(c, { studentRef: v.need('student', 'Student reference'), category: kind, year: v.need('year', 'Academic year'), assessment: v.text('assessment'), needs, award: v.money('award', 'Award'), fundId: v.id('fund', 'Fund'), replaces: v.idOrNone('replaces') });
    if (files.length) await attach(c, 'bursary', id, files);
    return { go: `/education/bursaries/${id}`, said: 'Assessment recorded. Someone else now needs to approve the award.' };
  });
}
export async function decide(f: FormData): Promise<Said> {
  return act(f, async (c, v) => { const yes = v.text('decision') === 'approve'; await decideBursary(c, v.id('id', 'Award'), yes, v.text('comment')); return yes ? 'Award approved. It is now a cost of the fund, and owed to the student.' : `Declined. ${await heard(c, v.id('id', 'Award'))}`; });
}
export async function takeBack(f: FormData): Promise<Said> { return act(f, async (c, v) => { await withdrawBursary(c, v.id('id', 'Award')); return 'Withdrawn. The fund is free to spend it again.'; }); }
