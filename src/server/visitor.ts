import { randomUUID } from 'node:crypto';
import { cookies, headers } from 'next/headers';
import { type Visitor, deviceFrom } from './connect/hmrc';
import { Ctx, UserError } from './context';
import { isId, overHttps, whereFrom } from './session';

const COOKIE = 'newbooks_device';
/** Who is asking, from what, and from where, for services that have to be told. The page adds what only a browser knows, in a field called device. */
export async function visitor(ctx: Ctx, device: string): Promise<Visitor> {
  const jar = await cookies(), h = await headers(), had = jar.get(COOKIE)?.value, id = isId(had) ? had : randomUUID();
  jar.set(COOKIE, id, { httpOnly: true, sameSite: 'lax', path: '/', maxAge: 400 * 86_400, secure: await overHttps() });
  const d = deviceFrom(device, id, h.get('user-agent') ?? '');
  if (!d) throw new UserError('This page couldn\'t work out what HMRC has to be told about your device. Reload it and try again.');
  const port = process.env.NEWBOOKS_PORT_HEADER;
  const [{ email }] = await ctx.db.q<{ email: string }>('select email from users where id = $1', [ctx.userId]);
  return { device: d, ...(await whereFrom()), port: port ? h.get(port) : null, at: new Date(), email };
}
