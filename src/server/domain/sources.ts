import { type Ctx, UserError, inTx, need } from '../context';
import { audit, one } from '../core';
import { type Link, begin, disconnect, linkOf, linkTo, saveOnLink } from '../connect/links';
import { missing, practises } from '../connect/services';
import { type Balance, type Settled, type Tenant, type TheirAccount, type TheirContact, type TheirCredit, type TheirInvoice, type TheirOrg, accountsOf, contactsOf, creditsOf, forget, invoicesById, invoicesOf, organisation, tenants, trialBalance } from '../connect/xero';
import { FILES, type FileKind, type MigrationReport, type Project, addRows, commitMigration, dropRows, files } from './migration';
import { HOME, isCurrency } from '@/lib/currency';
import { type Day, showDate } from '@/lib/dates';
import { listed } from '@/lib/words';

/**
 * Reading a move's closing figures straight from the system that is being left. What is read becomes the same rows a file would give,
 * so everything a move checks is checked in the same way: nothing is trusted because of where it came from.
 */
type Row = Record<string, string>;
export interface Read { org: TheirOrg; accounts: TheirAccount[]; balances: Balance[]; contacts: TheirContact[]; invoices: TheirInvoice[]; credits: TheirCredit[] }
export interface Shaped { files: Partial<Record<FileKind, Row[]>>; notes: string[] }
const pounds = (pence: number): string => (pence / 100).toFixed(2), count = (n: number, one_: string, many = `${one_}s`): string => `${n === 1 ? 'One' : n.toLocaleString('en-GB')} ${n === 1 ? one_ : many}`;
const sum = (xs: Settled[], to?: Day): number => xs.reduce((t, x) => t + (!to || x.on <= to ? x.amount : 0), 0);

/**
 * Turns what Xero says into a move's rows, as things stood at the end of the closing day. Xero says what is owed today, so anything
 * paid or credited after the closing day is put back: an invoice is worth its total, less only what had settled it by then.
 */
export function shape(r: Read, cutover: Day): Shaped {
  const notes: string[] = [], byId = new Map(r.accounts.map((a) => [a.id, a]));
  const tb = r.balances.filter((b) => b.debit || b.credit).map((b): Row => {
    // The report words an account as "Name (code)". The chart says the same thing for certain, so it is used where the two can be joined.
    const a = b.account ? byId.get(b.account) : undefined, said = /^(.*\S)\s*\(([^()]+)\)$/.exec(b.label);
    return { code: a ? a.code ?? a.name : said?.[2] ?? b.label, name: a?.name || said?.[1] || b.label, debit: pounds(b.debit), credit: pounds(b.credit) };
  });

  const used = new Map<string, Settled[]>();
  for (const c of r.credits) for (const u of c.used) if (u.invoice) used.set(u.invoice, [...(used.get(u.invoice) ?? []), u]);
  const unsure: string[] = [], items: Record<'ap' | 'ar', { party: string; ref: string; date: Day; due: Day | null; amount: number; type: 'invoice' | 'credit' | 'payment' | 'receipt'; own: [string, number] | null }[]> = { ap: [], ar: [] };
  let foreign = 0;
  // Something in another currency keeps it, beside the pounds it was entered at. A currency that can't be kept here comes in pounds alone.
  const apart = (x: { currency: string }): boolean => !!x.currency && x.currency !== r.org.currency;
  const worth = (amount: number, x: { currency: string; rate: number }): { amount: number; own: [string, number] | null } => { if (!apart(x)) return { amount, own: null }; foreign++; if (!isCurrency(x.currency)) lost.add(x.currency); return { amount: Math.round(amount / x.rate), own: isCurrency(x.currency) ? [x.currency, amount] : null }; };
  const lost = new Set<string>();
  const live = (status: string) => status === 'AUTHORISED' || status === 'PAID';
  for (const i of r.invoices) {
    if (i.date > cutover || !live(i.status)) continue;
    const pays = i.payments ?? [], creds = used.get(i.id) ?? [], label = `${i.contact} ${i.number || showDate(i.date)}`;
    let open = i.total - sum(pays, cutover) - sum(creds, cutover);
    // Xero's own figure for today is the check. Where it disagrees and nothing has happened since the closing day, today's figure is that day's too.
    const differs = i.total - sum(pays) - sum(creds) !== i.owed, since = [...pays, ...creds].some((x) => x.on > cutover);
    if (differs && !since) open = i.owed;
    if ((differs && since) || open < 0) unsure.push(label);
    if (open < 0) continue;
    if (open) items[i.side].push({ party: i.contact, ref: i.number || `No number, ${showDate(i.date)}`, date: i.date, due: i.due, ...worth(open, i), type: 'invoice' });
  }
  for (const c of r.credits) {
    if (c.date > cutover || !live(c.status)) continue;
    const label = `${c.contact} ${c.number || showDate(c.date)}`;
    let left = c.total - sum(c.used, cutover) - sum(c.refunds, cutover);
    const differs = c.total - sum(c.used) - sum(c.refunds) !== c.left, since = [...c.used, ...c.refunds].some((x) => x.on > cutover);
    if (differs && !since) left = c.left;
    if ((differs && since) || left < 0) unsure.push(label);
    if (left < 0) continue;
    if (left) items[c.side].push({ party: c.contact, ref: c.number || (c.kind === 'note' ? `Credit of ${showDate(c.date)}` : `Paid on account, ${showDate(c.date)}`), date: c.date, due: null, ...worth(left, c), type: c.kind === 'note' ? 'credit' : c.side === 'ap' ? 'payment' : 'receipt' });
  }
  // A move tells unpaid supplier items apart by supplier, reference and kind, and customer items by reference alone.
  const rows = (side: 'ap' | 'ar'): Row[] => {
    const seen = new Set<string>(), who = side === 'ap' ? 'supplier' : 'customer';
    return items[side].sort((a, b) => a.party.localeCompare(b.party) || a.date.localeCompare(b.date) || a.ref.localeCompare(b.ref)).map((x) => {
      const key = (ref: string) => (side === 'ap' ? `${x.party}|${ref}|${x.type === 'invoice' || x.type === 'credit' ? x.type : 'cash'}` : ref).toLowerCase();
      let ref = x.ref;
      for (let n = 2; seen.has(key(ref)); n++) ref = `${x.ref} (${n})`;
      seen.add(key(ref));
      return { [who]: x.party, reference: ref, date: x.date, due_date: x.due ?? '', amount: pounds(x.amount), type: x.type, ...(foreign ? { currency: x.own?.[0] ?? HOME, amount_in_currency: x.own ? pounds(x.own[1]) : '' } : {}) };
    });
  };
  const ap = rows('ap'), ar = rows('ar');

  let ruled = 0, unread = 0, archived = 0;
  const known = new Set(r.contacts.map((c) => c.name)), days = (t: TheirContact['bills']): string => { if (t?.days !== null && t?.days !== undefined) return String(t.days); if (t?.words) ruled++; return ''; };
  const people = (side: 'ap' | 'ar'): Row[] => {
    const named = new Set(items[side].map((x) => x.party)), out = r.contacts.filter((c) => (side === 'ap' ? c.supplier : c.customer) || named.has(c.name)).map((c): Row => {
      const base = { name: c.name, email: c.email ?? '', address: c.address ?? '' };
      if (side === 'ar') return { ...base, terms_days: days(c.sales) };
      const bank = (c.bank ?? '').replace(/\D/g, ''), ok = bank.length === 14;
      if (c.bank && !ok) unread++;
      return { ...base, vat_number: c.vat ?? '', terms_days: days(c.bills), sort_code: ok ? `${bank.slice(0, 2)}-${bank.slice(2, 4)}-${bank.slice(4, 6)}` : '', account_number: ok ? bank.slice(6) : '' };
    });
    // Somebody who is archived in Xero and still owes or is owed something has to be on the list, or their items would have nobody.
    for (const name of named) if (!known.has(name)) { archived++; out.push({ name }); }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  };
  const suppliers = people('ap'), customers = people('ar');

  if (r.org.demo) notes.push('This is Xero\'s own demo company, so the figures are made up.');
  if (unsure.length) notes.push(`${count(unsure.length, 'item')} couldn't be worked out for certain as ${unsure.length === 1 ? 'it' : 'they'} stood on ${showDate(cutover)}, because Xero's own figures for ${unsure.length === 1 ? 'it' : 'them'} don't add up. Check ${listed(unsure.slice(0, 6))}${unsure.length > 6 ? ` and ${unsure.length - 6} more` : ''} against the trial balance.`);
  if (foreign) notes.push(`${count(foreign, 'unpaid item is', 'unpaid items are')} in another currency. ${foreign === 1 ? 'It comes' : 'They come'} across with ${foreign === 1 ? 'its' : 'their'} own amount, and in pounds at the rate on each invoice.${lost.size ? ` NewBooks can't keep ${listed([...lost].sort())}, so those come across in pounds only.` : ''} Xero's own reports may value them at the closing day's rate instead, and then the unpaid items differ from the trial balance by that much. If they do, download the file, put in the values Xero's report gives, and add it again.`);
  if (archived) notes.push(`${count(archived, 'contact is', 'contacts are')} archived in Xero and still ${archived === 1 ? 'has' : 'have'} unpaid items, so ${archived === 1 ? 'it comes' : 'they come'} across by name only.`);
  if (ruled) notes.push(`${count(ruled, 'contact is', 'contacts are')} asked to pay by a rule about the month, such as the 20th of the month after. NewBooks counts days from the invoice, so ${ruled === 1 ? 'it comes' : 'they come'} across with 30 days. Change that afterwards if it isn't near enough.`);
  if (unread) notes.push(`${count(unread, 'supplier\'s bank details weren\'t', 'suppliers\' bank details weren\'t')} a sort code and an account number that NewBooks could read, so they were left out.`);
  notes.push('Drafts, and invoices still waiting to be approved, aren\'t in Xero\'s ledger, so they stay behind.');
  notes.push('Open orders, uncleared bank items, fixed assets, items in stock, amounts paid in advance, contracts and past transactions aren\'t read from Xero. Add them as files if you want them.');
  return { files: { trial_balance: tb, suppliers, customers, open_ap: ap, open_ar: ar }, notes };
}

// A move and where it reads from ------------------------------------------------------------------

interface Sourced extends Project { source_link: string | null; source_account: string | null; source_name: string | null }
const move = (ctx: Ctx, id: string, lock = false) => one<Sourced>(ctx, `select * from migrations_in where org_id = $1 and id = $2${lock ? ' for update' : ''}`, [ctx.org.id, id]);
/** Whether a move is from a system that NewBooks can read itself. So far that is Xero. */
export const readable = (m: Pick<Project, 'source_system'>): boolean => /\bxero\b/i.test(m.source_system);
/** What a set of rows that was read, and not added as a file, is called. */
const READ = /^Xero, read /, KINDS = ['trial_balance', 'suppliers', 'customers', 'open_ap', 'open_ar'] as const;
const STOPPED = 'The reading stopped part-way, probably because the server was restarted. Start it again.';
/** Whether two sets of rows say the same thing. The database gives a row's columns back in an order of its own, so they are compared by name. */
const same = (a: Row[] | undefined, b: Row[]): boolean => !!a && a.length === b.length && a.every((r, i) => { const ks = Object.keys(r); return ks.length === Object.keys(b[i]).length && ks.every((k) => r[k] === b[i][k]); });

export interface Fetch { id: string; status: 'running' | 'done' | 'failed'; step: string; problem: string | null; found: { kind: FileKind; rows: number }[]; notes: string[]; started_at: string; finished_at: string | null; by: string | null }
export interface Source {
  name: 'Xero';
  /** Why it can't be used on this server yet, for whoever could put that right. */
  closed: string | null; practice: boolean;
  link: Link | null; orgs: Tenant[]; chosen: { id: string; name: string } | null; fetch: Fetch | null;
}
/** Where a move from Xero has got to with reading from it. Null for a move from anywhere else. */
export async function sourceOf(ctx: Ctx, id: string): Promise<Source | null> {
  need(ctx, 'migration.run');
  const m = await move(ctx, id);
  if (!readable(m)) return null;
  const tied = m.source_link ? await linkOf(ctx, m.source_link) : null, link = tied && tied.status !== 'off' ? tied : await linkTo(ctx, 'xero'), orgs: Tenant[] = Array.isArray(link?.settings.orgs) ? link.settings.orgs : [];
  const [f] = await ctx.db.q<Fetch & { stale: boolean }>(`select f.id, f.status, f.step, f.problem, f.found, f.notes, f.started_at, f.finished_at, u.name as by, f.status = 'running' and f.beat_at < now() - interval '3 minutes' as stale
    from migration_fetches f left join users u on u.id = f.started_by where f.org_id = $1 and f.migration_id = $2 order by f.started_at desc, f.id desc limit 1`, [ctx.org.id, id]);
  const { stale, ...rest } = f ?? { stale: false }, fetch = f ? (stale ? { ...(rest as Fetch), status: 'failed' as const, problem: STOPPED } : (rest as Fetch)) : null;
  return { name: 'Xero', closed: missing('xero', ctx.org), practice: practises(ctx.org), link, orgs, chosen: link?.status === 'on' && m.source_link === link.id && m.source_account ? { id: m.source_account, name: m.source_name ?? 'Xero' } : null, fetch };
}

/** Sends somebody to Xero to agree, and brings them back to the move. */
export async function connectSource(ctx: Ctx, id: string): Promise<string> {
  need(ctx, 'migration.run');
  const m = await move(ctx, id);
  if (m.status === 'committed') throw new UserError('This move is finished.');
  if (!readable(m)) throw new UserError('NewBooks reads from Xero itself. For any other system, add its files.');
  return begin(ctx, 'xero', { name: 'Xero', back: `/migration/${id}` });
}
async function tie(ctx: Ctx, link: string, t: Tenant, only?: string): Promise<void> {
  await inTx(ctx, async (c) => {
    for (const m of await c.db.q<Sourced>(`select * from migrations_in where org_id = $1 and status <> 'committed' and ($2::uuid is null or id = $2) for update`, [c.org.id, only ?? null])) {
      if (!readable(m) || (m.source_link === link && m.source_account === t.id)) continue;
      await c.db.q('update migrations_in set source_link = $2, source_account = $3, source_name = $4 where id = $1', [m.id, link, t.id, t.name]);
      await audit(c, 'migration', m.id, 'source', `Set to read from ${t.name} in Xero`);
    }
  });
}
/** What to tell somebody who has just come back from agreeing at Xero. With one organisation there is nothing more to ask. */
export async function afterAgreeingSource(ctx: Ctx, link: string): Promise<string> {
  const orgs = await tenants(ctx, link);
  await saveOnLink(ctx, link, { orgs });
  if (!orgs.length) return 'Connected to Xero, but no organisation was chosen there. Connect again, and choose the organisation to read.';
  if (orgs.length > 1) return `Connected to Xero. It shares ${orgs.length} organisations, so say which one to read.`;
  await tie(ctx, link, orgs[0]);
  return `Connected to Xero. NewBooks can now read ${orgs[0].name}.`;
}
/** Says which of several organisations a move reads from. */
export async function chooseSource(ctx: Ctx, id: string, tenant: string): Promise<string> {
  need(ctx, 'migration.run');
  const s = await sourceOf(ctx, id), t = s?.orgs.find((o) => o.id === tenant);
  if (!s?.link || s.link.status !== 'on') throw new UserError('Connect to Xero first.');
  if (!t) throw new UserError('Choose one of the organisations that Xero shares.');
  await tie(ctx, s.link.id, t, id);
  return `NewBooks will read ${t.name}.`;
}

/** Everything a move needs from Xero, asked for in turn. `say` is told how far it has got. */
async function readAll(ctx: Ctx, link: string, tenant: string, cutover: Day, say: (step: string) => Promise<void>): Promise<Read> {
  await say('Reading the organisation\'s details');
  const org = await organisation(ctx, link, tenant);
  if (org.currency !== 'GBP') throw new UserError(`${org.name} keeps its books in ${org.currency || 'another currency'}. NewBooks keeps them in pounds, so it can't read this organisation.`);
  await say('Reading the chart of accounts');
  const accounts = await accountsOf(ctx, link, tenant);
  await say(`Reading the trial balance at ${showDate(cutover)}`);
  const balances = await trialBalance(ctx, link, tenant, cutover);
  if (!balances.some((b) => b.debit || b.credit)) throw new UserError(`${org.name} has no balances in Xero at ${showDate(cutover)}. Check the date of the closing balances.`);
  await say('Reading contacts');
  const contacts = await contactsOf(ctx, link, tenant, (n) => say(`Reading contacts: ${n.toLocaleString('en-GB')} so far`));
  const invoices: TheirInvoice[] = [];
  for (const side of ['ap', 'ar'] as const) {
    const what = side === 'ap' ? 'supplier invoices' : 'customer invoices';
    await say(`Reading unpaid ${what}`);
    invoices.push(...await invoicesOf(ctx, link, tenant, { side, status: 'AUTHORISED', upTo: cutover }, (n) => say(`Reading unpaid ${what}: ${n.toLocaleString('en-GB')} so far`)));
    // One that has been paid in full since the closing day was still owed on it. The paid ones are looked through in their short form, and only those are read in full.
    await say(`Looking for ${what} paid since ${showDate(cutover)}`);
    const since = (await invoicesOf(ctx, link, tenant, { side, status: 'PAID', upTo: cutover, short: true }, (n) => say(`Looking for ${what} paid since ${showDate(cutover)}: ${n.toLocaleString('en-GB')} looked at`))).filter((i) => !i.paidOn || i.paidOn > cutover);
    if (since.length) invoices.push(...await invoicesById(ctx, link, tenant, since.map((i) => i.id), (n) => say(`Reading ${what} paid since ${showDate(cutover)}: ${n.toLocaleString('en-GB')} of ${since.length.toLocaleString('en-GB')}`)));
  }
  await say('Reading credit notes and payments on account');
  const credits = await creditsOf(ctx, link, tenant, cutover);
  return { org, accounts, balances, contacts, invoices, credits };
}

/** Starts a reading. Only one goes on at a time for a move. */
export async function startFetch(ctx: Ctx, id: string): Promise<string> {
  need(ctx, 'migration.run');
  return inTx(ctx, async (c) => {
    const m = await move(c, id, true), l = m.source_link ? await linkOf(c, m.source_link) : null;
    if (m.status === 'committed') throw new UserError('This move is finished.');
    if (!l || l.status !== 'on' || !m.source_account) throw new UserError('Connect to Xero first.');
    await c.db.q("update migration_fetches set status = 'failed', finished_at = nb_now(), problem = $3 where org_id = $1 and migration_id = $2 and status = 'running' and beat_at < now() - interval '3 minutes'", [c.org.id, id, STOPPED]);
    if ((await c.db.q("select 1 from migration_fetches where org_id = $1 and migration_id = $2 and status = 'running'", [c.org.id, id])).length) throw new UserError('NewBooks is already reading from Xero. This page changes when it has finished.');
    const [f] = await c.db.q<{ id: string }>("insert into migration_fetches (org_id, migration_id, started_by, step) values ($1,$2,$3,'Starting') returning id", [c.org.id, id, c.userId]);
    return f.id;
  });
}
/** Does a reading that was started. Whatever goes wrong is said on the move's page, so this never fails. */
export async function runFetch(ctx: Ctx, fetchId: string): Promise<void> {
  const say = async (step: string) => { await ctx.db.q("update migration_fetches set step = $3, beat_at = now() where org_id = $1 and id = $2 and status = 'running'", [ctx.org.id, fetchId, step]); };
  try {
    const f = await one<{ migration_id: string }>(ctx, 'select migration_id from migration_fetches where org_id = $1 and id = $2', [ctx.org.id, fetchId]), m = await move(ctx, f.migration_id);
    if (!m.source_link || !m.source_account) throw new UserError('Connect to Xero first.');
    const read = await readAll(ctx, m.source_link, m.source_account, m.cutover, say), shaped = shape(read, m.cutover), name = `Xero, read ${showDate(ctx.today)}`;
    await say('Putting what was read with the move');
    const found: Fetch['found'] = [], kept: FileKind[] = [];
    await inTx(ctx, async (c) => {
      const had = await files(c, m.id);
      for (const kind of KINDS) {
        const rows = shaped.files[kind] ?? [];
        // A file that somebody added themselves is theirs. It may be this one put right, so it isn't replaced.
        if (had[kind] && !READ.test(had[kind]!.filename)) { kept.push(kind); continue; }
        // What is the same as last time is left as it is, so that a rehearsal of it still stands.
        if (rows.length) { if (!same(had[kind]?.rows, rows)) await addRows(c, m.id, kind, name, rows); found.push({ kind, rows: rows.length }); } else if (had[kind]) await dropRows(c, m.id, kind);
      }
      const notes = [...(kept.length ? [`${listed(kept.map((k) => FILES[k].name))} ${kept.length === 1 ? 'was left as you added it' : 'were left as you added them'}, and not replaced by what Xero has.`] : []), ...shaped.notes];
      await audit(c, 'migration', m.id, 'read', `Read from ${read.org.name} in Xero: ${found.length ? listed(found.map((x) => `${x.rows === 1 ? 'one row' : `${x.rows.toLocaleString('en-GB')} rows`} of ${FILES[x.kind].name.toLowerCase()}`)) : 'nothing'}`);
      await c.db.q("update migration_fetches set status = 'done', step = 'Finished', finished_at = nb_now(), found = $3, notes = $4 where org_id = $1 and id = $2", [c.org.id, fetchId, JSON.stringify(found), JSON.stringify(notes)]);
    });
  } catch (e) {
    if (!(e instanceof UserError)) console.error('Reading a move from Xero failed', e);
    await ctx.db.q("update migration_fetches set status = 'failed', finished_at = nb_now(), problem = $3 where org_id = $1 and id = $2 and status = 'running'", [ctx.org.id, fetchId, e instanceof UserError ? e.message : 'Something went wrong while NewBooks was reading. Nothing was changed. Try again.']).catch(() => undefined);
  }
}
/** Reads now and waits for it, where nobody has a page to come back to. */
export async function fetchNow(ctx: Ctx, id: string): Promise<Fetch> {
  await runFetch(ctx, await startFetch(ctx, id));
  return (await sourceOf(ctx, id))!.fetch!;
}

/** Ends the agreement with Xero and forgets its keys. True when Xero was told as well. */
export async function endSource(ctx: Ctx, id: string): Promise<boolean> {
  need(ctx, 'migration.run');
  const m = await move(ctx, id), tied = m.source_link ? await linkOf(ctx, m.source_link) : null, l = tied && tied.status !== 'off' ? tied : readable(m) ? await linkTo(ctx, 'xero') : null;
  if (!l || l.status === 'off') return false;
  const told = l.status === 'on' ? await forget(ctx, l) : false;
  await disconnect(ctx, l.id);
  // The move says so too, because that is where somebody would look for it.
  await inTx(ctx, (c) => audit(c, 'migration', id, 'source_ended', told ? 'Disconnected from Xero, which was told to forget the agreement' : 'Disconnected from Xero'));
  return told;
}
/** Ends an agreement with Xero from the list of connections. */
export async function endXero(ctx: Ctx, l: Link): Promise<boolean> {
  const told = l.status === 'on' ? await forget(ctx, l) : false;
  await disconnect(ctx, l.id);
  return told;
}
/** Loads a move, and then lets go of the system it was read from, because nothing more is wanted from it. */
export async function finishMove(ctx: Ctx, id: string): Promise<MigrationReport> {
  const r = await commitMigration(ctx, id);
  await endSource(ctx, id).catch((e) => { if (!(e instanceof UserError)) console.error('Ending the agreement with Xero failed', e); });
  return r;
}
/** Once a day: an agreement that nothing has been read through for a month is ended, so that none is left open after a move that was given up. */
export async function tidySource(ctx: Ctx, l: Link): Promise<void> {
  const [idle] = await ctx.db.q<{ idle: boolean }>("select coalesce(used_at, started_at) < nb_now() - interval '30 days' as idle from connections where org_id = $1 and id = $2", [ctx.org.id, l.id]);
  if (!idle?.idle) return;
  await forget(ctx, l);
  await ctx.db.q("update connections set status = 'off', secret = null, expires_at = null, ended_at = nb_now() where org_id = $1 and id = $2 and status = 'on'", [ctx.org.id, l.id]);
  await inTx(ctx, (c) => audit(c, 'connection', l.id, 'disconnected', 'Disconnected from Xero, because nothing had been read from it for a month'));
}
