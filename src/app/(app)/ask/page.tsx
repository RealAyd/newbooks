import Link from 'next/link';
import { Ask } from '@/components/ask';
import { Page } from '@/components/ui';
import { aiAvailable, aiOn } from '@/server/ai';
import { suggestions, turns } from '@/server/assistant';
import { allowed } from '@/server/context';
import { Query, query, screen } from '@/server/session';

export default async function AskPage({ searchParams }: { searchParams: Query }) {
  const c = await screen('assistant.use'), q = await query(searchParams), on = aiOn(c.org);
  return <Page title="Ask about your accounts" lead={on ? 'Claude looks up what it needs in the records you may see, and writes the answer. NewBooks calculates every figure.' : 'Answers come from your own records by fixed rules, and every figure can be traced to its transactions.'}>
    <Ask start={await turns(c, 6)} examples={suggestions(c)} first={q.q?.slice(0, 1000)} />
    {!on && allowed(c, 'settings.manage') && <p className="more">{aiAvailable() ? <>For questions in any wording, <Link href="/settings#assistant">turn on Claude in Settings</Link>. It means sending the records needed for each answer to Anthropic.</> : 'Questions in any wording need a Claude API key, which whoever runs NewBooks for you can add.'}</p>}
  </Page>;
}
