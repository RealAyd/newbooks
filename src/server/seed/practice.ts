import type { Ctx } from '../context';
import { webHeaders } from '../connect/hmrc';
import { type Link, finish } from '../connect/links';
import { practise } from '../connect/practice';
import { PRACTICE, isService } from '../connect/services';

/** Somebody in the demonstration agrees on a practice copy's page, by the same steps as a person trying it. */
export async function agree(ctx: Ctx, to: string): Promise<Link> {
  const q = new URLSearchParams(to.split('?')[1]), k = q.get('service') ?? '';
  if (!isService(k)) throw new Error(`No practice copy of ${k}`);
  const r = await practise(ctx, k, new Request(`${PRACTICE}/${k}/agree?${q}&answer=yes`));
  return (await finish(ctx, Object.fromEntries(new URL(r.headers.get('location')!, PRACTICE).searchParams))).link;
}
/** What an ordinary office computer tells HMRC about itself. */
export const desk = (ctx: Ctx): Record<string, string> => webHeaders(ctx, { device: { id: '6f1c2b1e-4a0d-4f63-9a51-2d8a7b9e0c11', agent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', screens: [{ w: 1920, h: 1080, scale: 1, depth: 24 }], window: { w: 1536, h: 864 }, zone: 0 }, ip: null, port: null, at: new Date(`${ctx.today}T10:00:00Z`), email: `${ctx.userName.toLowerCase().replaceAll(' ', '.')}@calderfinch.example` });
