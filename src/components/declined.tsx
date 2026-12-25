import Link from 'next/link';
import type { ReactNode } from 'react';
import { letItGo } from '@/app/(app)/work/do';
import { Form, Send } from './form';
import { Go, Note } from './ui';
import type { Ctx } from '@/server/context';
import type { Earlier } from '@/server/domain/again';
import { money } from '@/lib/money';
import { full } from '@/lib/words';

const mine = (c: Ctx, entity: string, id?: string) => c.db.q<{ id: string; title: string; detail: string }>("select entity_id as id, title, detail from tasks where org_id = $1 and kind = 'turned_down' and entity_type = $2 and assignee_id = $3 and status = 'open' and ($4::uuid is null or entity_id = $4) order by created_on desc, title, entity_id", [c.org.id, entity, c.userId, id ?? null]);
export const LetGo = ({ id, quiet }: { id: string; quiet?: boolean }) => <Form act={letItGo} className="plain-form"><input type="hidden" name="id" value={id} /><Send kind={quiet ? 'link' : 'plain'}>Take it off my list</Send></Form>;

/** On the record itself: who said no, why, and what can be done about it. */
export async function Declined({ c, entity, id, by, why, newer, children }: { c: Ctx; entity: string; id: string; by: string | null; why: string | null; /** What took its place. */ newer?: { href: string | null; number: string; says: string } | null; children?: ReactNode }) {
  const listed = (await mine(c, entity, id)).length > 0;
  return <Note tone={newer ? 'plain' : 'bad'}><p>{`${by ?? 'A colleague'} turned this down${why ? `: ${full(why)}` : '.'}`}</p>
    {newer ? <p>{newer.says} {newer.href ? <Link href={newer.href}>{newer.number}</Link> : newer.number}.</p> : (children || listed) && <div className="buttons">{children}{listed && <LetGo id={id} />}</div>}</Note>;
}
/** For whoever decides on something that was sent again: what it takes the place of, and what was said about that. */
export function InPlaceOf({ before: [last, ...rest], href, unit = '', bare, children }: { before: Earlier[]; href?: (id: string) => string | null; /** What the amounts are, such as " before VAT". */ unit?: string; /** Inside a list, where a note would be too much. */ bare?: boolean; children?: ReactNode }) {
  if (!last) return null;
  const name = (e: Earlier) => { const to = href?.(e.id); return to ? <Link href={to}>{e.number}</Link> : e.number; }, no = (e: Earlier) => (e.why ? `: ${full(e.why)}` : '.');
  const text = <><p>This takes the place of {name(last)}{`, for ${money(last.amount)}${unit}${last.declined ? `, which ${last.by ?? 'a colleague'} turned down${no(last)}` : '.'}`}{children}</p>
    {rest.filter((e) => e.declined).map((e) => <p key={e.id}>{`${e.by ?? 'A colleague'} ${last.declined ? 'also ' : ''}turned down `}{name(e)}{`, for ${money(e.amount)}${unit}${no(e)}`}</p>)}</>;
  return bare ? text : <Note>{text}</Note>;
}
/** For what has no page of its own, or isn't only theirs: each one this person was turned down for. */
export async function MyDeclined({ c, entity, id, again }: { c: Ctx; entity: string; id?: string; again?: (id: string) => string }) {
  return <>{(await mine(c, entity, id)).map((t) => <Note key={t.id} tone="bad"><p>{`${full(t.title)} ${full(t.detail)}`}</p><div className="buttons">{again && <Go href={again(t.id)}>Change it and ask again</Go>}<LetGo id={t.id} /></div></Note>)}</>;
}
