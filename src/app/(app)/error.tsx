'use client';
import { Broken } from '@/components/trouble';
export default function Failed({ reset, error }: { error: Error & { digest?: string }; reset: () => void }) { return <div className="page narrow"><Broken reset={reset} digest={error.digest} /></div>; }
