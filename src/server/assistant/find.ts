import { Ctx, UserError, allowed, hasModule } from '../context';
import { similarity, tokens } from '../domain/coding';
import { accounts } from '../domain/ledger';
import { Report } from '../reports/types';
import { available } from '../reports';

export interface Named { id: string; code: string; name: string }
export type Kind = 'account' | 'supplier' | 'customer' | 'department' | 'bank' | 'fund';

/** The names a person may see and might mention. */
export async function names(ctx: Ctx, kind: Kind): Promise<Named[]> {
  if (kind === 'account') return allowed(ctx, 'ledger.view') ? accounts(ctx) : [];
  if (kind === 'supplier' && !allowed(ctx, 'ap.view')) return [];
  if (kind === 'fund' && !(allowed(ctx, 'education.view') && hasModule(ctx.org, 'education'))) return [];
  if (kind === 'customer' && !(allowed(ctx, 'ar.view') && hasModule(ctx.org, 'receivables'))) return [];
  const table = { supplier: 'suppliers', customer: 'customers', department: 'departments', bank: 'bank_accounts', fund: 'funds' }[kind], code = kind === 'bank' ? 'account_number' : 'code';
  return ctx.db.q<Named>(`select id, ${code} as code, name from ${table} where org_id = $1 order by name, id`, [ctx.org.id]);
}

/** Words every name of that kind can share, which don't help to tell one from another. */
const COMMON: Record<Kind, RegExp> = { account: /\b(the|our|account|balance|ledger|control)\b/gi, supplier: /\b(ltd|limited|llp|plc|supplier|services|group)\b/gi, customer: /\b(ltd|limited|llp|plc|customer|group)\b/gi, department: /\b(the|department|team|dept)\b/gi, bank: /\b(the|bank|account)\b/gi, fund: /\b(the|fund|funds|grant|to|\d+)\b/gi };
const bare = (kind: Kind, s: string) => s.replace(COMMON[kind], ' ').trim() || s;

/** Finds the one thing meant by a name or code, or says what it could have been. */
export async function resolve(ctx: Ctx, kind: Kind, text: string): Promise<Named> {
  const all = await names(ctx, kind), t = text.trim(), low = t.toLowerCase();
  const exact = all.find((x) => x.id === t || x.code?.toLowerCase() === low || x.name.toLowerCase() === low || `${x.code} ${x.name}`.toLowerCase() === low);
  if (exact) return exact;
  const want = tokens(bare(kind, t)), scored = all.map((x) => { const has = tokens(bare(kind, x.name)); return { x, all: [...want].every((w) => has.has(w)), s: similarity(bare(kind, t), bare(kind, x.name)), extra: has.size }; });
  const full = scored.filter((s) => want.size && s.all).sort((a, b) => a.extra - b.extra), close = scored.filter((s) => s.s > 0).sort((a, b) => b.s - a.s || a.extra - b.extra);
  if (full.length && (full.length === 1 || full[0].extra < full[1].extra)) return full[0].x;
  const some = (full.length ? full : close).slice(0, 5).map((s) => s.x.name);
  throw new UserError(some.length ? `"${t}" could be more than one ${kind}: ${some.join(', ')}. Say which one.` : `No ${kind} is called "${t}".`);
}

/** Names that a question mentions, longest first, so "IT equipment" wins over "equipment". */
export async function mentioned(ctx: Ctx, kind: Kind, question: string): Promise<Named[]> {
  const said = tokens(question);
  return (await names(ctx, kind)).map((x) => ({ x, has: tokens(bare(kind, x.name)) }))
    // A company is often called by its first name alone, so one distinctive first word is enough for those.
    .filter(({ x, has }) => has.size && ([...has].every((w) => said.has(w)) || (['supplier', 'customer', 'bank'].includes(kind) && firstWord(kind, x.name).length > 3 && said.has(firstWord(kind, x.name)))))
    .sort((a, b) => b.has.size - a.has.size).map(({ x }) => x);
}
const firstWord = (kind: Kind, name: string) => [...tokens(bare(kind, name))][0] ?? '';

export function reportFor(ctx: Ctx, wanted: string): Report {
  const all = available(ctx), low = wanted.trim().toLowerCase(), hit = all.find((r) => r.id === low || r.title.toLowerCase() === low);
  if (hit) return hit;
  const best = all.map((r) => ({ r, s: similarity(low.replace(/-/g, ' '), r.title) })).sort((a, b) => b.s - a.s)[0];
  if (best && best.s >= 0.6) return best.r;
  throw new UserError(`There is no report called "${wanted}" that you can open.`);
}
