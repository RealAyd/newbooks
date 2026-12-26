import { papers } from '@/app/(app)/messages/do';
import { Form, Send } from '@/components/form';
import { Note } from '@/components/ui';
import { allowed, type Ctx } from '@/server/context';
import { unsent } from '@/server/domain/mail';
import { refusal } from '@/lib/unsent';

/** For anything written that hasn't gone: let it go now, or say it went another way. */
export const Settle = ({ ids, send }: { ids: string[]; /** Whether it can go by email. */ send?: boolean }) => <Form act={papers} className="plain-form"><input type="hidden" name="ids" value={ids.join(',')} />
  <div className="buttons">{send && <Send name="do" value="send">{ids.length > 1 ? `Send all ${ids.length}` : 'Send it now'}</Send>}<Send kind="plain" name="do" value="sent">{ids.length > 1 ? 'I\'ve sent them myself' : 'I\'ve sent it myself'}</Send></div></Form>;
/** On a record whose email hasn't gone: what hasn't, why, and what to do about it. Shows nothing when it has, or when it will by itself. */
export async function Unsent({ c, kind, about, what }: { c: Ctx; kind: string; about: string[]; /** For example "This invoice hasn't been sent to the customer". */ what: (n: number) => string }) {
  const u = await unsent(c, kind, about);
  if (!u) return null;
  const next = u.why ? `${u.why}. Download it and send it yourself${u.why.endsWith('address') ? ', or add an address and send it from here' : ''}.` : refusal(u.error) ?? 'It can go now.';
  return <Note tone="hold"><p>{`${what(u.ids.length)}. ${next}`}</p>{allowed(c, 'messages.manage') && <Settle ids={u.ids} send={!u.why} />}</Note>;
}
