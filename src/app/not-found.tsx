import Link from 'next/link';
export default function NotFound() {
  return <main className="page narrow alone"><title>Not found, NewBooks</title><header className="top"><h1>That page or record isn&apos;t here</h1><p className="lead">The link may be old, or the record may belong to another organisation. Switch organisation if you have more than one, or search for it.</p></header><div className="buttons"><Link className="btn main" href="/">Go to your home page</Link><Link className="btn" href="/documents">Search records</Link></div></main>;
}
