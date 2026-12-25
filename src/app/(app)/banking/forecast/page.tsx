import Link from 'next/link';
import { Chart } from '@/components/chart';
import { Page, Sect } from '@/components/ui';
import { cashForecast } from '@/server/domain/banking';
import { screen } from '@/server/session';
import { showDate, showDay } from '@/lib/dates';
import { acc, money } from '@/lib/money';

export default async function Forecast() {
  const c = await screen('bank.view', 'banking'), f = await cashForecast(c, c.today), both = f.weeks.some((w) => w.planned !== w.close), last = f.weeks.at(-1)!;
  return <Page title="Cash forecast" lead={`${money(f.opening)} is in the bank now. On what is already known, the lowest point is ${money(f.lowest.amount)} in the week of ${showDay(f.lowest.week)}.${both ? ` Adding the rest of the budget, it is ${money(f.lowestPlanned.amount)} in the week of ${showDay(f.lowestPlanned.week)}.` : ''}`}>
    <Chart height={280} chart={{ kind: 'line', title: 'Bank balance at the end of each week', labels: f.weeks.map((w) => showDay(w.start)), series: [{ name: 'What is already known', values: f.weeks.map((w) => w.close) }, ...(both ? [{ name: 'With the rest of the budget', values: f.weeks.map((w) => w.planned), muted: true }] : [])] }} />
    <Sect title="Week by week" lead="Open a week to see every item in it.">
      <div className="weeks"><div className="week head" aria-hidden="true"><span>Week of</span><span className="n">In</span><span className="n">Out</span><span className="n">At the end</span></div>
        {f.weeks.map((w) => <details key={w.start} className="week-box"><summary className="week"><span>{showDate(w.start)}</span><span className="n"><i className="phone-only">In </i>{acc(w.in)}</span><span className="n"><i className="phone-only">Out </i>{acc(w.out)}</span><span className={w.close < 0 ? 'n bad' : 'n'}><i className="phone-only">End </i>{acc(w.close)}</span></summary>
          {w.items.length ? <div className="scroll"><table className="figures"><caption className="unseen">{`Items in the week of ${showDate(w.start)}`}</caption><tbody>{w.items.map((i, k) => <tr key={k}><td>{showDay(i.date)}</td><th scope="row">{i.href ? <Link href={i.href}>{i.what}</Link> : i.what}<span className="sub">{i.kind}</span></th><td className="n">{acc(i.amount)}</td></tr>)}</tbody></table></div> : <p className="empty">Nothing is known for this week yet.</p>}
          {w.budgeted.length > 0 && <p className="sub">{`The budget also has ${w.budgeted.length} item${w.budgeted.length === 1 ? '' : 's'} falling in this week that nobody has invoiced or ordered. They are only in the grey line.`}</p>}</details>)}</div>
    </Sect>
    <Sect title="How this is worked out"><ul className="prose">{f.assumptions.map((a) => <li key={a}>{a}</li>)}</ul><p className="prose">{`After ${showDate(last.end)} the forecast stops, because little beyond it is known.`}</p></Sect>
  </Page>;
}
