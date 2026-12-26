import { Ctx, UserError, allowed, hasModule, need } from '../context';
import { aiOn } from '../ai';
import { mayUseClaude, within } from '../limits';
import { askClaude } from './claude';
import type { Answer, Engine, Turn } from './types';
import { understand } from './understand';

export type { Answer, Engine, Found, Turn } from './types';
const KEPT_ROWS = 60, AN_HOUR = 60;

/** Answers by rules alone. Used when AI is off, and whenever Claude can't answer. */
export async function byRules(ctx: Ctx, question: string): Promise<Answer> {
  try {
    const u = await understand(ctx, question);
    if (u.found.length) return { text: [...u.lead, ...u.found.map((f) => f.said)].join('\n\n'), found: u.found.map((f, i) => (i ? f : { ...f, basis: [...u.basis, ...f.basis] })), unsupported: [] };
    return { text: 'That question didn\'t match a report or a record. Try naming a supplier, an account, a reference such as PO-00045, or one of the examples below.', found: [], unsupported: [] };
  } catch (e) {
    if (e instanceof UserError) return { text: e.message, found: [], unsupported: [] };
    throw e;
  }
}

/** Long tables are kept in part. The link beside each one opens all of it. */
const trimmed = (a: Answer): Answer => ({ ...a, found: a.found.map((f) => (f.result && f.result.rows.length > KEPT_ROWS ? { ...f, result: { ...f.result, rows: f.result.rows.slice(0, KEPT_ROWS) }, basis: [...f.basis, `Showing the first ${KEPT_ROWS} of ${f.result.rows.length} rows. The total covers all of them.`] } : f)) });

export async function ask(ctx: Ctx, question: string, step: (what: string) => void = () => {}): Promise<Turn> {
  need(ctx, 'assistant.use');
  const q = question.replace(/\s+/g, ' ').trim();
  if (!q) throw new UserError('Type a question.');
  if (q.length > 1_000) throw new UserError('Keep the question under 1,000 characters.');
  let engine: Engine = 'rules', answer: Answer | null = null, note: string | undefined;
  if (aiOn(ctx.org)) {
    if (!(await within(ctx.db, `org:${ctx.org.id}`, 'question', AN_HOUR, 60))) note = 'Your organisation has asked Claude a lot of questions in the last hour, so NewBooks answered this one with its own rules.';
    else if (!(await mayUseClaude(ctx.db, ctx.org.id))) note = 'Claude has been used as much as it may be today, so NewBooks answered this one with its own rules.';
    else {
      const a = await askClaude(ctx, q, await recent(ctx), step);
      if ('failed' in a) note = `${a.failed}, so NewBooks answered with its own rules.`; else { answer = a; engine = 'claude'; }
    }
  }
  answer ??= { ...(await byRules(ctx, q)), ...(note ? { note } : {}) };
  const [row] = await ctx.db.q<{ id: string; at: string }>('insert into assistant_turns (org_id, user_id, question, answer, engine) values ($1,$2,$3,$4,$5) returning id, at', [ctx.org.id, ctx.userId, q, JSON.stringify(trimmed(answer)), engine]);
  return { id: row.id, question: q, answer: trimmed(answer), engine, at: row.at };
}
/** The last few questions of this sitting, so that "and in October?" makes sense. */
const recent = async (ctx: Ctx): Promise<Turn[]> => (await ctx.db.q<Turn>("select * from assistant_turns where org_id = $1 and user_id = $2 and at > now() - interval '2 hours' order by at desc, id limit 5", [ctx.org.id, ctx.userId])).reverse();

/** A person's own questions. Nobody else can see them. */
export const turns = async (ctx: Ctx, limit = 12): Promise<Turn[]> => { need(ctx, 'assistant.use'); return ctx.db.q<Turn>('select * from assistant_turns where org_id = $1 and user_id = $2 order by at desc, id limit $3', [ctx.org.id, ctx.userId, limit]); };

/** Questions worth asking, for what this person does and what this organisation has switched on. */
export function suggestions(ctx: Ctx): string[] {
  const has = (m: Parameters<typeof hasModule>[1]) => hasModule(ctx.org, m), out: [boolean, string][] = [
    [has('budgeting'), 'Why is spending above budget this month?'],
    [has('purchasing') && has('payables'), 'Which invoices are outstanding because someone hasn\'t completed a GRN?'],
    [allowed(ctx, 'documents.view'), 'Find every invoice relating to building maintenance last year'],
    [has('purchasing'), 'Which suppliers have increased their prices?'],
    [has('contracts'), 'Which contracts should we reconsider before renewal?'],
    [true, 'Prepare my monthly management accounts and presentation'],
    [true, 'Explain the movement in the accruals account'],
    [has('audit') && allowed(ctx, 'audit.view'), 'Retrieve the documentation requested by the auditors'],
    [has('tax') && ctx.org.sector === 'business', 'Calculate our estimated corporation tax liability and explain the adjustments'],
    [has('education'), 'How much of each fund is still held?'],
    [has('banking'), 'Will we run out of cash in the next three months?'],
  ];
  return out.filter(([ok]) => ok).map(([, q]) => q);
}
