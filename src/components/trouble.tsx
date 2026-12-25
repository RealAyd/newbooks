'use client';
import Link from 'next/link';

/** What someone sees when a page or record doesn't exist, or isn't theirs to see. */
export const Missing = () => <><title>Not found, NewBooks</title><header className="top"><h1>That page or record isn&apos;t here</h1><p className="lead">The link may be old, or the record may belong to another organisation. Switch organisation if you have more than one, or search for it.</p></header><div className="buttons"><Link className="btn main" href="/">Go to your home page</Link><Link className="btn" href="/documents">Search records</Link></div></>;
/** What someone sees when a page fails. Nothing was saved, and the reference finds the cause in the server's log. */
export const Broken = ({ reset, digest }: { reset: () => void; digest?: string }) => <><header className="top"><h1>This page couldn&apos;t be opened</h1><p className="lead">Nothing has been changed. Try again, and if it keeps happening, give your administrator this reference{digest ? `: ${digest}` : ''}.</p></header><div className="buttons"><button type="button" className="btn main" onClick={reset}>Try again</button><a className="btn" href="/">Go to your home page</a></div></>;
