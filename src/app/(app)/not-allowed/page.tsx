import { Go, Page } from '@/components/ui';
import { ROLES } from '@/server/context';
import { me } from '@/server/session';

export default async function NotAllowed() {
  const c = await me();
  return <Page title="That page isn't open to you" narrow lead={`You are signed in as ${ROLES[c.role].toLowerCase()} at ${c.org.name}. Either your role doesn't include it, or ${c.org.name} doesn't use that part of NewBooks. Whoever manages settings can change both.`}><Go href="/">Go to your home page</Go></Page>;
}
