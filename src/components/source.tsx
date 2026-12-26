import { Form, Send } from './form';
import { when } from './trail';
import { Note } from './ui';
import { Watching } from './watching';
import type { Said } from '@/server/act';
import { FILES } from '@/server/domain/migration';
import type { Source } from '@/server/domain/sources';
import { listed } from '@/lib/words';

type Act = (f: FormData) => Promise<Said>;
/** Reading a move's figures straight from Xero: connecting, saying which organisation, reading, and what came of it. */
export function FromXero({ s, id, at, acts }: { s: Source; id: string; /** The closing day, in words. */ at: string; acts: { connect: Act; choose: Act; read: Act; leave: Act } }) {
  const hidden = <input type="hidden" name="id" value={id} />, f = s.fetch, on = s.link?.status === 'on', running = f?.status === 'running';
  const what = `the trial balance, suppliers, customers and what was unpaid on ${at}`;
  if (s.closed && !on) return <Note>{`NewBooks can read ${what} from Xero itself, once whoever runs this server has registered it with Xero. Until then, export them from Xero and add the files below.`}</Note>;
  return <div className="source">
    {!on && <>
      <p>{`NewBooks can read ${what} from Xero itself. It only reads, and it disconnects by itself once the balances are loaded.`}</p>
      {s.practice && <p className="sub">This is a demonstration, so Xero is a practice copy that is part of NewBooks. It holds a made-up joinery business.</p>}
      {s.link?.problem && <Note tone="bad">{s.link.problem}</Note>}
      <Form act={acts.connect} label="Connect to Xero">{hidden}<div className="buttons"><Send>{s.link ? 'Connect to Xero again' : 'Connect to Xero'}</Send></div></Form>
    </>}
    {on && !s.chosen && (s.orgs.length ? <Form act={acts.choose} label="Which organisation to read" className="form">{hidden}
      <label className="field"><span>The organisation to read</span><select name="org" required defaultValue="">{[<option key="" value="" disabled>Choose one</option>, ...s.orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)]}</select></label>
      <div className="buttons"><Send>Read this one</Send></div></Form>
      : <><Note tone="hold">No organisation was chosen at Xero, so there is nothing to read. Connect again, and choose the organisation there.</Note><Form act={acts.connect} label="Connect to Xero">{hidden}<div className="buttons"><Send>Connect to Xero again</Send></div></Form></>)}
    {on && s.chosen && <>
      <p>{`Connected to ${s.chosen.name} in Xero${s.practice ? ', the practice copy' : ''}. NewBooks only reads from it.`}</p>
      {running && <><p className="reading" aria-live="polite">{`${f.step}.`}</p><Watching /></>}
      {f?.status === 'failed' && <Note tone="bad">{f.problem}</Note>}
      {f?.status === 'done' && <><p>{`Read ${when(f.finished_at ?? f.started_at)}${f.by ? ` by ${f.by}` : ''}: ${f.found.length ? listed(f.found.map((x) => `${x.rows === 1 ? 'one row' : `${x.rows.toLocaleString('en-GB')} rows`} of ${FILES[x.kind].name.toLowerCase()}`)) : 'nothing that wasn\'t already here'}.`}</p>
        {f.notes.length > 0 && <ul className="prose notes">{f.notes.map((n) => <li key={n}>{n}</li>)}</ul>}</>}
      {!running && <div className="buttons">
        <Form act={acts.read} className="plain-form" label={`Read the figures at ${at}`}>{hidden}<Send kind={f?.status === 'done' ? 'plain' : 'main'}>{f?.status === 'done' ? 'Read them again' : f?.status === 'failed' ? 'Try again' : `Read the figures at ${at}`}</Send></Form>
        <Form act={acts.leave} className="plain-form" label="Disconnect from Xero" sure="Disconnect from Xero? What was read stays with the move.">{hidden}<Send kind="link">Disconnect</Send></Form>
      </div>}
    </>}
  </div>;
}
