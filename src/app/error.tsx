'use client';
import { Broken } from '@/components/trouble';
export default function Failed({ reset, error }: { error: Error & { digest?: string }; reset: () => void }) { return <main id="main" className="page narrow alone"><Broken reset={reset} digest={error.digest} /></main>; }
