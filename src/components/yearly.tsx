import Link from 'next/link';
import { Mark, Tell, type Tone } from './ui';
import type { Check } from '@/server/domain/close';

const TONE = { done: 'good', todo: 'hold', note: 'wait' } as const, SAYS = { done: 'Done', todo: 'Not done yet', note: 'Worth checking' };
/** What has to be true before something can be finished, each with where to put it right. */
export function CheckList({ list, here }: { list: Check[]; /** The page they are on, which needs no link to itself. */ here?: string }) {
  return <ul className="checks close">{list.map((k) => <li key={k.key}><Mark tone={TONE[k.state]} /><span><b>{k.title}</b><small>{k.detail}</small><span className="unseen">{SAYS[k.state]}</span></span>
    {k.href && k.href !== here && <Link href={k.href}>{k.go ?? 'Open'}<span className="unseen">{` ${k.title}`}</span></Link>}</li>)}</ul>;
}
/** Where a year's accounts or a tax return have got to. */
export function Stage({ is }: { is: 'none' | 'draft' | 'approved' | 'with' | 'filed' | 'final' | 'sent' | 'elsewhere' }) {
  const [tone, text]: [Tone, string] = { none: ['quiet', 'Not started'], draft: ['wait', 'Being prepared'], approved: ['wait', 'Approved by the directors'], with: ['wait', 'With Companies House'], filed: ['good', 'Filed at Companies House'], final: ['good', 'Declared'], sent: ['good', 'Sent'], elsewhere: ['quiet', 'Kept elsewhere'] }[is] as [Tone, string];
  return <Tell tone={tone}>{text}</Tell>;
}
