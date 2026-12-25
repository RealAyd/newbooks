'use client';
export default function Broken({ reset, error }: { error: Error & { digest?: string }; reset: () => void }) {
  return <main className="page narrow alone"><header className="top"><h1>This page couldn&apos;t be opened</h1><p className="lead">Nothing has been changed. Try again, and if it keeps happening, give your administrator this reference{error.digest ? `: ${error.digest}` : ''}.</p></header><div className="buttons"><button type="button" className="btn main" onClick={reset}>Try again</button><a className="btn" href="/">Go to your home page</a></div></main>;
}
