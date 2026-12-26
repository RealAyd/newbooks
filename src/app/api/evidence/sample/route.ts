import { sampleChoice, samplePack } from '@/server/domain/auditing';
import { file, forMe } from '@/server/serve';
import { asked } from '@/lib/pick';

/** The evidence for every item in a sample, in one ZIP. */
export async function GET(req: Request) {
  return forMe(async (c) => { const p = await samplePack(c, sampleChoice(c, asked(req.url))); return file(p.name, 'application/zip', p.data); }, true);
}
