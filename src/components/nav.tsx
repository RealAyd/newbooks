'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { changeOrg, signOut } from '@/app/do';
import { Form, Send } from './form';

export interface NavGroup { name: string; links: { href: string; label: string; count?: number }[] }
/** The longest match wins, so an open invoice keeps "Invoices" marked and not "Payment runs". */
const best = (path: string, all: string[]): string | undefined => all.filter((h) => path === h || (h !== '/' && path.startsWith(`${h}/`))).sort((a, b) => b.length - a.length)[0];

export function Side({ groups, orgs, org, name, role, note }: { groups: NavGroup[]; orgs: { id: string; name: string }[]; org: { id: string; name: string }; name: string; role: string; note?: string }) {
  const path = usePathname(), [on, set] = useState(false), here = best(path, groups.flatMap((g) => g.links.map((l) => l.href))), form = useRef<HTMLDivElement>(null);
  useEffect(() => set(false), [path]);
  return <div className={on ? 'side on' : 'side'}>
    <div className="side-top"><Link href="/" className="brand">NewBooks</Link><button type="button" className="btn small menu" aria-expanded={on} aria-controls="menu" onClick={() => set(!on)}>{on ? 'Close menu' : 'Menu'}</button></div>
    <div className="side-rest" id="menu">
      <div className="org" ref={form}>{orgs.length > 1 ? <Form act={changeOrg} keep className="plain-form" label="Organisation"><label><span className="unseen">Organisation</span><select name="org" defaultValue={org.id} key={org.id} onChange={(e) => e.currentTarget.form?.requestSubmit()}>{orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></label></Form> : <p className="org-name">{org.name}</p>}{note && <p className="org-note">{note}</p>}</div>
      <nav aria-label="Main">{groups.map((g) => <div key={g.name || 'top'}>{g.name && <h2>{g.name}</h2>}<ul>{g.links.map((l) => <li key={l.href}><Link href={l.href} aria-current={l.href === here ? 'page' : undefined}>{l.label}{!!l.count && <span className="count">{l.count}<span className="unseen"> waiting</span></span>}</Link></li>)}</ul></div>)}</nav>
      <div className="whoami"><Link href="/account" aria-label={`${name}, your account`}><b>{name}</b></Link><span>{role}</span><Form act={signOut} className="plain-form"><Send kind="link">Sign out</Send></Form></div>
    </div>
  </div>;
}
