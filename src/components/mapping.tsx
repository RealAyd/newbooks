'use client';
import { useState } from 'react';
import { acc } from '@/lib/money';

interface Option { id: string; label: string; group: string }
interface Old { code: string; name: string; balance: number; to: string }
/** Says where each old account goes. Those still without a home come first, because they stop the move. */
export function Mapping({ rows, accounts, lines, from }: { rows: Old[]; accounts: Option[]; lines: { id: string; label: string }[]; from: string }) {
  const [map, setMap] = useState<Record<string, string>>(() => Object.fromEntries(rows.map((r) => [r.code, r.to]))), [every, setEvery] = useState(false), groups = [...new Set(accounts.map((a) => a.group))];
  // What was missing when the page opened stays in view while it is being filled in.
  const [open] = useState(() => new Set(rows.filter((r) => !r.to && r.balance).map((r) => r.code))), left = rows.filter((r) => r.balance && !map[r.code]).length, shown = every ? rows : rows.filter((r) => open.has(r.code));
  return <div className="stack">
    <input type="hidden" name="mapping" value={JSON.stringify(rows.map((r) => ({ code: r.code, to: map[r.code] ?? '' })))} />
    <p role="status">{left ? `${left === 1 ? 'One account with a balance still needs' : `${left} accounts with a balance still need`} a home.` : 'Every account with a balance has a home.'}</p>
    {shown.length > 0 && <div className="scroll"><table className="list mapping"><caption className="unseen">Where each old account goes</caption><thead><tr><th scope="col">{`In ${from}`}</th><th scope="col" className="n">Balance</th><th scope="col">In NewBooks</th></tr></thead><tbody>{shown.map((r) => <tr key={r.code} className={r.balance && !map[r.code] ? 'gap' : undefined}>
      <th scope="row">{`${r.code} ${r.name}`}</th><td className="n">{acc(r.balance)}</td>
      <td><select aria-label={`Where ${r.code} ${r.name} goes`} value={map[r.code] ?? ''} onChange={(e) => setMap({ ...map, [r.code]: e.target.value })}><option value="">{r.balance ? 'Choose an account' : 'Leave out, it has no balance'}</option>{groups.map((g) => <optgroup key={g} label={g}>{accounts.filter((a) => a.group === g).map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}</optgroup>)}<optgroup label="Add it as a new account under">{lines.map((l) => <option key={l.id} value={`new:${l.id}`}>{l.label}</option>)}</optgroup></select></td>
    </tr>)}</tbody></table></div>}
    {rows.length > open.size && <button type="button" className="btn small" onClick={() => setEvery(!every)}>{every ? 'Show only those that needed a home' : `Check ${open.size ? `the other ${rows.length - open.size}` : `all ${rows.length}`} accounts`}</button>}
  </div>;
}
