import { connection } from 'next/server';
import { Missing } from '@/components/trouble';
/** Made for each visit, because a page made beforehand can't carry the word that src/proxy.ts lets its scripts run by. */
export default async function NotFound() { await connection(); return <main id="main" className="page narrow alone"><Missing /></main>; }
