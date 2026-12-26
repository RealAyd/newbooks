import { randomUUID } from 'node:crypto';
import { cookies, headers } from 'next/headers';
import { type Visitor, deviceFrom } from './connect/hmrc';
import { Ctx, UserError } from './context';
import { isId } from './session';

const COOKIE = 'newbooks_device';
/** Who is asking, from what, and from where, for services that have to be told. The page adds what only a browser knows, in a field called device. */
export async function visitor(ctx: Ctx, device: string): Promise<Visitor> {
  const jar = await cookies(), h = await headers(), had = jar.get(COOKIE)?.value, id = isId(had) ? had : randomUUID();
  jar.set(COOKIE, id, { httpOnly: true, sameSite: 'lax', path: '/', maxAge: 400 * 86_400, secure: h.get('x-forwarded-proto')?.split(',')[0] === 'https' });
  const d = deviceFrom(device, id, h.get('user-agent') ?? '');
  if (!d) throw new UserError('This page couldn\'t work out what HMRC has to be told about your device. Reload it and try again.');
  // Each server the request passes through adds the address it came from at the end. Only the ones that whoever runs NewBooks put there can be trusted.
  const hops = Math.max(1, Math.trunc(Number(process.env.NEWBOOKS_HOPS)) || 1), via = (h.get('x-forwarded-for') ?? '').split(',').map((s) => s.trim()).filter(Boolean), port = process.env.NEWBOOKS_PORT_HEADER;
  const [{ email }] = await ctx.db.q<{ email: string }>('select email from users where id = $1', [ctx.userId]);
  return { device: d, ip: via.at(-hops) ?? null, port: port ? h.get(port) : null, at: new Date(), email };
}

/** Where somebody is asking from. A bank counts a person at their screen differently from software asking by itself, and wants their address to tell. */
export async function whereFrom(): Promise<{ ip: string | null }> {
  const h = await headers(), hops = Math.max(1, Math.trunc(Number(process.env.NEWBOOKS_HOPS)) || 1), via = (h.get('x-forwarded-for') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return { ip: via.at(-hops) ?? null };
}
