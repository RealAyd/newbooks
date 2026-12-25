import { Form, Open, Send } from './form';
import { attachFiles } from '@/app/(app)/files';
import type { Ctx } from '@/server/context';
import { ACCEPT, docsFor } from '@/server/domain/documents';
import { showDate } from '@/lib/dates';

const size = (n: number) => (n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1000))} KB`);
/** The papers behind a record, and a way to add more. */
export async function Papers({ c, type, id, add, none = 'No papers yet.' }: { c: Ctx; type: string; id: string; add?: boolean; none?: string }) {
  const docs = await docsFor(c, type, id);
  return <div className="stack">
    {docs.length ? <ul className="papers">{docs.map((d) => <li key={d.id}><a href={`/api/documents/${d.id}`} target="_blank" rel="noreferrer">{d.filename}</a><small>{`${showDate(d.on_date)}, ${size(d.size)}`}</small></li>)}</ul> : <p className="empty">{none}</p>}
    {add && <Open label="Add a file" kind="link"><Form act={attachFiles}><input type="hidden" name="type" value={type} /><input type="hidden" name="id" value={id} /><input type="file" name="files" multiple required accept={ACCEPT} aria-label="Files" /><div className="buttons"><Send>Add to this record</Send></div></Form></Open>}
  </div>;
}
