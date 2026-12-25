import '@fontsource-variable/atkinson-hyperlegible-next/index.css';
import './globals.css';
import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = { description: 'From requisition to audit, your finance work connected and automated.', robots: { index: false } };
export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#EDF0F2' };
export default function Root({ children }: { children: ReactNode }) {
  return <html lang="en-GB"><body>{children}</body></html>;
}
