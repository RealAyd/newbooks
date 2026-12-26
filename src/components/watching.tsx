'use client';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

/** Shows the page afresh every couple of seconds while something goes on behind it, so that whoever is waiting sees how far it has got. */
export function Watching({ every = 2000 }: { every?: number }) {
  const router = useRouter();
  useEffect(() => { const t = setInterval(() => router.refresh(), every); return () => clearInterval(t); }, [router, every]);
  return null;
}
