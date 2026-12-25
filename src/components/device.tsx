'use client';
import { useEffect, useRef, useState } from 'react';

/** What the law says HMRC has to be told about the device a VAT request comes from. It goes with the form it is in, and nowhere else. */
export function Device({ now }: { /** Sends the form by itself as soon as the page is ready. */ now?: boolean }) {
  const [v, set] = useState(''), box = useRef<HTMLInputElement>(null), gone = useRef(false);
  useEffect(() => { if (now && v && !gone.current) { gone.current = true; box.current?.form?.requestSubmit(); } }, [now, v]);
  useEffect(() => {
    const note = () => set(JSON.stringify({ agent: navigator.userAgent, screens: [{ w: screen.width, h: screen.height, scale: devicePixelRatio, depth: screen.colorDepth }], window: { w: innerWidth, h: innerHeight }, zone: -new Date().getTimezoneOffset() }));
    note(); addEventListener('resize', note);
    return () => removeEventListener('resize', note);
  }, []);
  return <input ref={box} type="hidden" name="device" value={v} />;
}
