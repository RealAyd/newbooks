'use client';
import { useEffect, useRef, useState } from 'react';
import type { Said } from '@/server/act';

/** Looks for an answer while somebody has the page open, less and less often. NewBooks goes on looking by itself after they leave. */
export function Asking({ act }: { act: (f: FormData) => Promise<Said> }) {
  const [tries, set] = useState(0), gone = useRef(false);
  useEffect(() => { gone.current = false; return () => { gone.current = true; }; }, []);
  useEffect(() => {
    if (tries >= 12) return;
    const t = setTimeout(() => { act(new FormData()).catch(() => undefined).finally(() => { if (!gone.current) set((n) => n + 1); }); }, Math.min(4000 * 1.5 ** tries, 60_000));
    return () => clearTimeout(t);
  }, [tries, act]);
  return <p className="sub" aria-live="polite">{tries >= 12 ? 'NewBooks goes on asking every ten minutes, so you don\'t have to wait here.' : 'NewBooks is asking HMRC for its answer. This page changes when it comes.'}</p>;
}
