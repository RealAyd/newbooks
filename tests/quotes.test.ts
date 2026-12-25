import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { World, invariants, mail, world } from './world';
import { addMember, signUp, ctxFor, saveSettings } from '@/server/org';
import { ask as question } from '@/server/assistant';
import { sendInvoices } from '@/server/domain/portal';
import { run } from '@/server/reports';
import { deliver, receive, upload } from '@/server/domain/mail';
import { captureInvoice, saveSupplier } from '@/server/domain/payables';
import { NewRequisition, canDecide, createRequisition, decideRequisition, withdraw } from '@/server/domain/purchasing';
import { addQuote, askForQuotes, goWithout, noQuote, quotesFor, removeQuote, whoCouldQuote } from '@/server/domain/quotes';
import { priceOf, readByRules } from '@/server/domain/extract';
import { trail } from '@/server/domain/trail';
import { gist, ownWords } from '@/lib/words';
import { paper } from '@/lib/pdf';
import { money } from '@/lib/money';

type Post = { to: string; subject: string; text: string };
/** Keeps the requests for a quote and lets everything else through. */
const box = () => { const got: Post[] = []; return { got, sendMail: async (m: Post) => { if (/quote/.test(m.subject)) got.push(m); } }; };
/** A quotation as a supplier would send it. */
const quotation = (o: { from: string; net: number; vat?: number; title?: string; number?: string; about?: string; totals?: [string, string][] }): Uint8Array => paper({
  title: o.title ?? 'Quotation', from: { name: o.from, lines: ['4 Canal Street, Leeds LS1 4AB'] }, to: { name: 'Test Ltd', lines: ['1 High Street, York'] }, meta: [['Quote number', o.number ?? 'Q-2210'], ['Date', '14 October 2026'], ...(o.about ? [['Your reference', o.about] as [string, string]] : [])],
  columns: [{ label: 'Description', w: 250 }, { label: 'Quantity', w: 60, right: true }, { label: 'Unit price', w: 90, right: true }, { label: 'Net', w: 99, right: true }], rows: [['Monitors, 27 inch', '10', money(Math.round(o.net / 10), { symbol: false }), money(o.net, { symbol: false })]],
  totals: o.totals ?? [['Subtotal', money(o.net)], ['VAT at 20%', money(o.vat ?? o.net / 5)], ['Total', money(o.net + (o.vat ?? o.net / 5))]],
});
const invoice = (number: string, net: number, title = 'Invoice'): Uint8Array => paper({ title, from: { name: 'Brightside Media Ltd', lines: ['VAT number GB 222 3334 44'] }, to: { name: 'Test Ltd', lines: ['1 High Street, York'] }, meta: [['Invoice number', number], ['Invoice date', '14 October 2026']],
  columns: [{ label: 'Description', w: 250 }, { label: 'Quantity', w: 60, right: true }, { label: 'Unit price', w: 90, right: true }, { label: 'Net', w: 99, right: true }], rows: [['Panels', '1', money(net, { symbol: false }), money(net, { symbol: false })]], totals: [['Net total', money(net)], ['VAT at 20%', money(net / 5)], ['Total', money(net * 1.2)]] });
const file = (name: string, bytes: Uint8Array) => ({ name, bytes });

describe('quotes', () => {
  let w: World, bright: string, corner: string;
  const staff = () => w.as('staff'), holder = () => w.as('holder');
  const ask = (o: Partial<NewRequisition> = {}, who = 'staff') => createRequisition(w.as(who), { title: 'Monitors for the studio', departmentId: w.dept('IT'), supplierId: w.supplier.screens, lines: [{ description: 'Monitors, 27 inch', qty: 10, unitPrice: 18_500, taxCode: 'S', accountId: w.acc('7100') }], ...o });
  const ask2 = (q: string) => question(w.as('manager'), q);
  const tasks = async (id: string) => (await w.db.q("select t.kind, t.title, t.detail, u.name as who from tasks t left join users u on u.id = t.assignee_id where t.entity_id = $1 and t.status = 'open' order by t.kind", [id]));
  const from = (key: 'bright' | 'corner' | 'screens', subject: string, body: string, attachments: { name: string; bytes: Uint8Array }[] = []) => receive(w.as('system'), { from: `sales@${key}.example`, subject, body, attachments });
  const rows = async (id: string) => (await quotesFor(staff(), id)).rows.map((q) => [q.company, q.price, q.state]);
  beforeAll(async () => {
    w = await world();
    bright = await saveSupplier(w.as('assistant'), { name: 'Brightside Media Ltd', email: 'sales@bright.example', vatNumber: 'GB222333444', termsDays: 30 });
    corner = await saveSupplier(w.as('assistant'), { name: 'Corner Studio', email: 'sales@corner.example', termsDays: 30 });
    await saveSupplier(w.as('assistant'), { name: 'By Post Ltd', termsDays: 30 });
  });
  afterAll(async () => { expect(await invariants(w)).toEqual({ ok: true, why: [] }); await w.db.close(); });
  const rule = async (quotes: { count: number; above: number } | null) => { await saveSettings(w.as('manager'), { quotes }); w.org.settings = { ...w.org.settings, quotes }; for (const who of ['staff', 'holder', 'manager', 'assistant', 'system', 'director', 'auditor']) w.as(who).org.settings = w.org.settings; };

  it('asks for none until somebody sets the rule, and compares any that are added', async () => {
    const r = await ask(); expect(r.short).toBe(0);
    expect((await tasks(r.id)).map((t) => t.kind)).toEqual(['approve_requisition']);
    const a = await addQuote(staff(), r.id, { company: 'Brightside Media', net: 170_000 });
    expect(a).toMatchObject({ company: 'Brightside Media Ltd', price: 170_000, withVat: false });
    const q = await quotesFor(holder(), r.id); expect(q).toMatchObject({ needed: 0, short: 0, has: 2, saving: 15_000, cheaper: { company: 'Brightside Media Ltd', more: -15_000 } });
    // Without the rule nobody is made to explain the choice.
    expect((await decideRequisition(holder(), r.id, true)).poNumber).toMatch(/^PO/);
    await expect(addQuote(staff(), r.id, { company: 'Late Ltd', net: 1_00 })).rejects.toThrow(/already been ordered/);
  });
  it('refuses a rule that makes no sense', async () => {
    await expect(saveSettings(w.as('manager'), { quotes: { count: 1, above: 0 } })).rejects.toThrow(/two to five/); await expect(saveSettings(w.as('manager'), { quotes: { count: 3, above: -1 } })).rejects.toThrow(/zero or more/);
    await expect(saveSettings(w.as('assistant'), { quotes: { count: 3, above: 0 } })).rejects.toThrow(/role/);
  });
  it('holds a request until it has enough, and leaves smaller ones alone', async () => {
    await rule({ count: 3, above: 150_000 });
    expect((await ask({ lines: [{ description: 'Stand', qty: 1, unitPrice: 150_000, taxCode: 'S', accountId: w.acc('7100') }] })).short).toBe(0);
    const r = await ask(); expect(r.short).toBe(2);
    expect(await tasks(r.id)).toEqual([{ kind: 'get_quotes', title: `Get 2 more quotes for ${r.number}: Monitors for the studio`, detail: expect.stringContaining('It needs 3 and has 1.'), who: 'staff' }]);
    expect(await canDecide(holder(), r.id)).toMatchObject({ ok: false, why: 'It needs 3 quotes and has 1, so it isn\'t ready for a decision.' });
    await expect(decideRequisition(holder(), r.id, true, 'Fine')).rejects.toThrow(/needs 3 quotes/);
    await addQuote(staff(), r.id, { company: 'Orbit Displays', net: 190_000, note: 'Delivery is extra.' });
    expect((await tasks(r.id))[0].title).toMatch(/^Get one more quote for/);
    expect((await addQuote(holder(), r.id, { company: 'Corner Studio', net: 200_000 })).quotes.short).toBe(0);
    expect((await tasks(r.id)).map((t) => t.kind)).toEqual(['approve_requisition']);
    // The one that was asked for is the cheapest, so there is nothing to explain.
    expect(await decideRequisition(holder(), r.id, true)).toMatchObject({ poNumber: expect.any(String) });
  });
  it('goes back to whoever asked when a quote is taken away, and stays put once somebody has approved it', async () => {
    const r = await ask({ lines: [{ description: 'Monitors', qty: 10, unitPrice: 60_000, taxCode: 'S', accountId: w.acc('7100') }] });
    for (const [company, net] of [['Orbit Displays', 610_000], ['Corner Studio', 620_000]] as const) await addQuote(staff(), r.id, { company, net });
    const second = (await quotesFor(staff(), r.id)).rows[2]!;
    await removeQuote(staff(), second.id!); expect((await tasks(r.id)).map((t) => t.kind)).toEqual(['get_quotes']);
    await addQuote(staff(), r.id, { company: 'Corner Studio', net: 620_000 });
    expect(await decideRequisition(holder(), r.id, true)).toEqual({});
    await expect(removeQuote(staff(), (await quotesFor(staff(), r.id)).rows[2]!.id!)).rejects.toThrow(/already approved/);
    // A revised quote is still worth having before the last approval, and takes the place of the one before it.
    await addQuote(staff(), r.id, { company: 'corner studio', net: 590_000 }); expect(await rows(r.id)).toEqual([['Northlight Displays Ltd', 600_000, 'priced'], ['Corner Studio', 590_000, 'priced'], ['Orbit Displays', 610_000, 'priced']]);
    await expect(decideRequisition(w.as('manager'), r.id, true)).rejects.toThrow('Corner Studio is £100.00 cheaper. Say why Northlight Displays Ltd is the better choice.');
    await decideRequisition(w.as('manager'), r.id, true, 'Corner Studio can\'t deliver before the opening.');
  });
  it('writes to suppliers without giving anything away', async () => {
    const r = await ask({ justification: 'The old ones flicker, and we have £2,000 left.', neededBy: '2026-11-20' }), post = box();
    expect(await whoCouldQuote(staff(), r.id)).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'Brightside Media Ltd' }), expect.objectContaining({ name: 'Corner Studio' })]));
    expect((await whoCouldQuote(staff(), r.id)).map((s) => s.name)).not.toEqual(expect.arrayContaining(['By Post Ltd'])); expect((await whoCouldQuote(staff(), r.id)).map((s) => s.name)).not.toContain('Northlight Displays Ltd');
    expect(await askForQuotes(staff(), r.id, [bright, corner], '2026-10-23', 'Please include delivery.')).toEqual(['Brightside Media Ltd', 'Corner Studio']);
    await deliver(w.as('system'), undefined, post);
    expect(post.got.map((m) => m.to).sort()).toEqual(['sales@bright.example', 'sales@corner.example']);
    const m = post.got[0]!; expect(m.subject).toBe(`Request for a quote, ${r.number}`);
    for (const has of ['10 x Monitors, 27 inch', 'Please include delivery.', 'We need it by 20 Nov 2026.', 'by 23 Oct 2026', r.number]) expect(m.text).toContain(has);
    expect(m.text).not.toMatch(/£|185|1,850|Northlight|budget|flicker/i); expect(m.text).not.toContain(m.to.includes('bright') ? 'Corner' : 'Brightside');
    expect(await rows(r.id)).toEqual([['Northlight Displays Ltd', 185_000, 'priced'], ['Brightside Media Ltd', null, 'waiting'], ['Corner Studio', null, 'waiting']]);
    expect((await whoCouldQuote(staff(), r.id)).map((s) => s.name)).not.toContain('Corner Studio');
    await expect(askForQuotes(staff(), r.id, [], null)).rejects.toThrow(/who to ask/); await expect(askForQuotes(staff(), r.id, [bright], '2026-10-01')).rejects.toThrow(/hasn't passed/);
    await expect(askForQuotes(staff(), r.id, [(await w.db.q("select id from suppliers where name = 'By Post Ltd'"))[0].id], null)).rejects.toThrow('By Post Ltd has no email address.');
    await mail('off', () => expect(askForQuotes(staff(), r.id, [bright], null)).rejects.toThrow(/isn't connected/));
    // Their answers: one as a paper, one in a few words above the message they were answering.
    const one = await from('bright', `Re: Request for a quote, ${r.number}`, 'Hello, our quote is attached. It includes delivery.', [file('Q-2210.pdf', quotation({ from: 'Brightside Media Ltd', net: 179_000 }))]);
    expect(one).toMatchObject({ outcome: `Filed as their quote for ${r.number}, £1,790.00 before VAT.`, invoices: [], replyId: null, files: [{ name: 'Q-2210.pdf', quoteFor: r.number }] });
    expect((await tasks(r.id)).map((t) => t.kind)).toEqual(['get_quotes']);
    const two = await from('corner', `RE: Request for a quote, ${r.number}`, `Hi,\n\nWe could do these for £1,920 + VAT.\n\nCorner Studio\n\nOn 14 October 2026 at 09:12, Test Ltd <post@newbooks.example> wrote:\n> Hello,\n> Please could you give us a price for this?\n> 10 x Monitors, 27 inch`);
    expect(two.outcome).toBe(`Filed as their quote for ${r.number}, £1,920.00 before VAT.`);
    expect((await tasks(r.id)).map((t) => t.kind)).toEqual(['approve_requisition']);
    const q = await quotesFor(staff(), r.id); expect(q.rows.map((x) => [x.company, x.price, x.more, x.note, x.filename])).toEqual([['Northlight Displays Ltd', 185_000, null, null, null], ['Brightside Media Ltd', 179_000, -6_000, 'Hello, our quote is attached. It includes delivery.', 'Q-2210.pdf'], ['Corner Studio', 192_000, 7_000, 'We could do these for £1,920 + VAT.', null]]);
    expect((await w.db.q("select kind, entity_id from messages where id = any($1::uuid[])", [[one.messageId, two.messageId]]))).toEqual([{ kind: 'quote', entity_id: r.id }, { kind: 'quote', entity_id: r.id }]);
    expect((await w.db.q("select kind, count(*)::int as n from automation_log where entity_id = $1 and kind like 'quote%' group by kind order by kind", [r.id]))).toEqual([{ kind: 'quote_read', n: 2 }, { kind: 'quote_request', n: 2 }]);
    expect((await w.db.q("select 1 from messages where kind = 'enquiry_reply'")).length).toBe(0);
  });
  it('leaves an answer without one clear price for a person', async () => {
    const r = await ask(); await askForQuotes(staff(), r.id, [bright, corner], null);
    const re = `Re: Request for a quote, ${r.number}`;
    expect((await from('bright', re, 'We can do £1,790 + VAT, or £1,650 + VAT for last year\'s model.')).outcome).toBe(`Filed with ${r.number}. It has no one clear price, so staff has been asked to read it.`);
    expect((await tasks(r.id)).find((t) => t.kind === 'enter_quote')).toMatchObject({ title: `Read what Brightside Media Ltd sent about ${r.number}`, who: 'staff' });
    await from('corner', re, 'Do you need them delivered to more than one address?');
    expect((await tasks(r.id)).find((t) => t.kind === 'enter_quote')!.title).toBe(`Read 2 answers about ${r.number}`);
    // Whoever only had a question can be written to again, and hears what was typed.
    expect((await whoCouldQuote(staff(), r.id)).map((s) => s.name)).toEqual(expect.arrayContaining(['Brightside Media Ltd', 'Corner Studio']));
    const post = box(); await askForQuotes(staff(), r.id, [corner], null, 'All to one address.'); await deliver(w.as('system'), undefined, post); expect(post.got.at(-1)).toMatchObject({ to: 'sales@corner.example', text: expect.stringContaining('All to one address.') });
    expect(await rows(r.id)).toEqual([['Northlight Displays Ltd', 185_000, 'priced'], ['Brightside Media Ltd', null, 'unread'], ['Corner Studio', null, 'waiting']]);
    await addQuote(staff(), r.id, { company: 'Brightside Media Ltd', net: 179_000 }); expect((await tasks(r.id)).map((t) => t.kind)).toEqual(['get_quotes']);
    // The words they sent stay beside the price that a person took from them.
    expect((await quotesFor(staff(), r.id)).rows[1]).toMatchObject({ price: 179_000, note: expect.stringContaining('last year\'s model') });
    await from('corner', re, 'Sorry, we are fully booked until March.'); const no = (await quotesFor(staff(), r.id)).rows[2]!;
    expect(await noQuote(staff(), no.id!)).toBe('Corner Studio'); await expect(noQuote(staff(), (await quotesFor(staff(), r.id)).rows[1]!.id!)).rejects.toThrow(/has given a price/);
    expect(await rows(r.id)).toEqual([['Northlight Displays Ltd', 185_000, 'priced'], ['Brightside Media Ltd', 179_000, 'priced'], ['Corner Studio', null, 'declined']]);
    expect((await tasks(r.id)).map((t) => t.kind)).toEqual(['get_quotes']);
    await expect(goWithout(staff(), r.id, 'No')).rejects.toThrow(/Say why/); await goWithout(staff(), r.id, 'Nobody else can deliver before the opening');
    expect((await tasks(r.id)).map((t) => t.kind)).toEqual(['approve_requisition']); await expect(goWithout(staff(), r.id, 'Asking twice')).rejects.toThrow(/already gone/);
    expect(await quotesFor(holder(), r.id)).toMatchObject({ short: 1, reason: 'Nobody else can deliver before the opening', by: 'staff' });
    await expect(decideRequisition(holder(), r.id, true)).rejects.toThrow(/£60.00 cheaper/);
    const { poId } = await decideRequisition(holder(), r.id, true, 'They fitted the last ones.');
    // The auditor sees both the shortfall and the reason, from the order as well as the request.
    const proof = (await trail(w.as('auditor'), 'po', poId!)).evidence.find((e) => /quotes/.test(e.what))!;
    expect(proof).toEqual({ what: 'At least 3 quotes compared', ok: false, detail: 'Northlight Displays Ltd £1,850.00, Brightside Media Ltd £1,790.00, before VAT. staff: Nobody else can deliver before the opening. Brightside Media Ltd was £60.00 cheaper. holder: They fitted the last ones.' });
  });
  it('tells a price from everything else a supplier writes about', async () => {
    const r = await ask(); await askForQuotes(staff(), r.id, [bright, corner], null);
    const re = `Re: Request for a quote, ${r.number}`, waiting = async () => (await quotesFor(staff(), r.id)).rows.filter((q) => q.state === 'waiting').length;
    await captureInvoice(w.as('assistant'), { supplierId: bright, supplierRef: 'BM-771', invoiceDate: '2026-10-01', lines: [{ description: 'Panels', qty: 1, unitPrice: 50_000, taxCode: 'S', accountId: w.acc('7100') }] });
    // A supplier who owes us a price can still be chasing a payment, and that needs a different answer.
    for (const body of ['Can you tell me when BM-771 will be paid?', 'Invoice BM-771 for £500 + VAT is overdue. Please advise.']) expect((await from('bright', 'Payment', body)).replyId).not.toBeNull();
    expect(await waiting()).toBe(2);
    // An invoice is entered as one, even when it comes in the same message as the price.
    const both = await from('bright', re, 'Quote attached. When will BM-771 be paid?', [file('Q-9.pdf', quotation({ from: 'Brightside Media Ltd', net: 170_000 })), file('BM-780.pdf', invoice('BM-780', 20_000))]);
    expect(both.files.find((f) => f.name === 'Q-9.pdf')).toMatchObject({ quoteFor: r.number }); expect(both.files.find((f) => f.name === 'BM-780.pdf')!.quoteFor).toBeUndefined(); expect(both.replyId).not.toBeNull();
    expect(await waiting()).toBe(1);
    // No number anywhere, but they owe one price and this is one.
    expect((await from('corner', 'Your monitors', 'We can do these for £1,700 plus VAT.')).outcome).toContain(`Filed as their quote for ${r.number}`); expect(await waiting()).toBe(0);
    expect((await tasks(r.id)).map((t) => t.kind)).toEqual(['approve_requisition']);
  });
  it('never enters a quote or a pro forma as an invoice', async () => {
    const q = await from('corner', 'A quote for you', 'As discussed.', [file('quote.pdf', quotation({ from: 'Corner Studio', net: 90_000 }))]);
    expect(q.invoices).toEqual([]); expect(q.outcome).toBe('quote.pdf: needs checking. This is a quote, not an invoice. Add it to the request it is for, or set it aside.');
    expect((await w.db.q("select t.title from tasks t join document_links l on l.document_id = t.entity_id where l.entity_id = $1 and t.kind = 'review_document'", [q.messageId]))).toEqual([{ title: 'Check a quote from Corner Studio' }]);
    const [p] = await upload(w.as('assistant'), [file('proforma.pdf', invoice('PF-12', 90_000, 'Pro forma invoice'))]);
    expect(p).toMatchObject({ invoiceId: null, said: 'needs checking. This is a pro forma. The VAT invoice that follows it is the one to enter.' });
  });
  it('keeps the prices when a request is changed, and what was asked for before becomes one of them', async () => {
    const r = await ask(); await addQuote(staff(), r.id, { company: 'Brightside Media Ltd', net: 170_000, note: 'Delivered', file: file('bright.pdf', quotation({ from: 'Brightside Media Ltd', net: 170_000, number: 'Q-3300' })) }); await askForQuotes(staff(), r.id, [corner], null);
    const next = await ask({ supplierId: bright, replaces: r.id, lines: [{ description: 'Monitors, 27 inch', qty: 10, unitPrice: 17_000, taxCode: 'S', accountId: w.acc('7100') }] });
    expect(next.short).toBe(1);
    expect(await rows(next.id)).toEqual([['Brightside Media Ltd', 170_000, 'priced'], ['Northlight Displays Ltd', 185_000, 'priced'], ['Corner Studio', null, 'waiting']]);
    expect((await quotesFor(staff(), next.id)).rows.map((q) => q.note)).toEqual(['Delivered', `The price asked for in ${r.number}`, null]); expect((await quotesFor(staff(), next.id)).rows[0]!.filename).toBe('bright.pdf');
    expect((await w.db.q('select status from requisitions where id = $1', [r.id]))[0].status).toBe('cancelled'); expect(await tasks(r.id)).toEqual([]);
    expect((await w.db.q("select summary from audit_log where entity_id = $1 and action = 'withdrawn'", [r.id]))[0].summary).toBe(`${r.number} replaced by ${next.number}`);
    // They were asked under the old number, and answer with it.
    expect((await from('corner', `Re: Request for a quote, ${r.number}`, 'Our price is £1,650 + VAT.')).outcome).toBe(`Filed as their quote for ${next.number}, £1,650.00 before VAT.`);
    expect((await tasks(next.id)).map((t) => t.kind)).toEqual(['approve_requisition']);
    // Somebody else's request can't be taken over this way.
    const other = await ask({ replaces: next.id, departmentId: w.dept('OPS') }, 'holder'); expect(await rows(other.id)).toHaveLength(1); expect((await w.db.q('select status from requisitions where id = $1', [next.id]))[0].status).toBe('submitted');
  });
  it('keeps a late answer without changing what was compared', async () => {
    const r = await ask(); await askForQuotes(staff(), r.id, [bright, corner], null); await goWithout(staff(), r.id, 'The show opens on Monday'); await decideRequisition(holder(), r.id, true);
    expect(await tasks(r.id)).toEqual([]);
    const late = await from('bright', `Re: Request for a quote, ${r.number}`, 'Sorry for the delay.', [file('late.pdf', quotation({ from: 'Brightside Media Ltd', net: 100_000 }))]);
    expect(late.outcome).toBe(`Kept with ${r.number}, which had already been decided.`); expect(late.replyId).toBeNull();
    expect((await quotesFor(staff(), r.id))).toMatchObject({ cheaper: null, short: 2 }); expect((await quotesFor(staff(), r.id)).rows[1]).toMatchObject({ company: 'Brightside Media Ltd', price: null, state: 'unread', filename: 'late.pdf' }); expect(await tasks(r.id)).toEqual([]);
  });
  it('says when an email asking for a price never arrived, and lets them be asked again', async () => {
    await deliver(w.as('system'), undefined, box());
    const r = await ask(); await askForQuotes(staff(), r.id, [bright, corner], null);
    const bounce = { sendMail: async (m: Post) => { if (m.to === 'sales@corner.example') throw Object.assign(new Error('550 No such user here'), { responseCode: 550 }); } };
    await deliver(w.as('system'), undefined, bounce);
    expect(await rows(r.id)).toEqual([['Northlight Displays Ltd', 185_000, 'priced'], ['Brightside Media Ltd', null, 'waiting'], ['Corner Studio', null, 'unsent']]);
    const who = (await whoCouldQuote(staff(), r.id)).map((s) => s.name); expect(who).toContain('Corner Studio'); expect(who).not.toContain('Brightside Media Ltd');
    const post = box(); await askForQuotes(staff(), r.id, [corner], null); await deliver(w.as('system'), undefined, post);
    expect(post.got.map((m) => m.to)).toEqual(['sales@corner.example']); expect((await rows(r.id))[2]).toEqual(['Corner Studio', null, 'waiting']);
    expect(await w.db.q("select status, count(*)::int as n from messages where entity_id = $1 and supplier_id = $2 group by status order by status", [r.id, corner])).toEqual([{ status: 'discarded', n: 1 }, { status: 'sent', n: 1 }]);
  });
  it('knows a company that has become a supplier since it gave its price, and lets its price be taken', async () => {
    const r = await ask(); expect((await addQuote(staff(), r.id, { company: 'Orbit Displays', net: 170_000 })).ready).toBe(false); expect((await quotesFor(staff(), r.id)).rows[1]).toMatchObject({ company: 'Orbit Displays', supplierId: null });
    const orbit = await saveSupplier(w.as('assistant'), { name: 'Orbit Displays Ltd.', email: 'sales@orbit.example', termsDays: 30 });
    expect((await quotesFor(staff(), r.id)).rows[1]).toMatchObject({ company: 'Orbit Displays', supplierId: orbit });
    const next = await ask({ supplierId: orbit, replaces: r.id, lines: [{ description: 'Monitors, 27 inch', qty: 10, unitPrice: 17_000, taxCode: 'S', accountId: w.acc('7100') }] });
    expect(await rows(next.id)).toEqual([['Orbit Displays', 170_000, 'priced'], ['Northlight Displays Ltd', 185_000, 'priced']]); expect(next.short).toBe(1);
    // The third is the one it was waiting for, whichever way it arrives.
    expect((await addQuote(staff(), next.id, { company: 'Corner Studio', net: 199_000 }))).toMatchObject({ ready: true, quotes: { short: 0, cheaper: null } }); expect((await addQuote(staff(), next.id, { company: 'By Post Ltd', net: 201_000 })).ready).toBe(false);
    await w.db.q("update suppliers set active = false where id = $1", [orbit]);
  });
  it('files what a supplier sends after signing in', async () => {
    const r = await ask(); await askForQuotes(staff(), r.id, [bright], null);
    const [u] = await w.db.q("insert into users (email, name, password_hash) values ('sam@bright.example', 'Sam at Brightside', 'none') returning id"); await addMember(w.as('system'), { name: 'Sam at Brightside', email: 'sam@bright.example', role: 'supplier', supplierId: bright, approvalLimit: 0 });
    const sam = (await ctxFor(w.db, w.org.id, u.id, w.as('staff').today))!;
    expect(await sendInvoices(sam, [file('Q-9.pdf', quotation({ from: 'Brightside Media Ltd', net: 188_000, number: 'Q-9', about: r.number })), file('INV-9.pdf', invoice('INV-9', 12_000))])).toEqual([
      { name: 'Q-9.pdf', said: `Received, and filed as your quote for ${r.number}.`, tone: 'hold' }, { name: 'INV-9.pdf', said: 'Received. Somebody will check it before it goes in the list.', tone: 'hold' }]);
    expect((await rows(r.id))[1]).toEqual(['Brightside Media Ltd', 188_000, 'priced']);
  });
  it('reports what was compared, what is waiting, and why', async () => {
    const waiting = await run(w.as('manager'), 'requests-waiting'), one = waiting.result.rows.find((x) => x.cells.waiting === 'more quotes (staff)'); expect(one).toBeTruthy();
    expect(waiting.result.rows.some((x) => /^(holder|finance)/.test(String(x.cells.waiting)))).toBe(true);
    const { result: x } = await run(w.as('auditor'), 'quotes'), rows = x.rows.map((v) => v.cells), why = rows.find((c) => /Nobody else can deliver/.test(String(c.why)))!;
    expect(why).toMatchObject({ supplier: 'Northlight Displays Ltd', price: 185_000, has: 2, needed: 3, other: 'Brightside Media Ltd', asked: 179_000, saving: 6_000, why: 'staff: Nobody else can deliver before the opening. holder: They fitted the last ones.' });
    expect(rows.every((c) => c.saving === null || (c.asked as number) + (c.saving as number) === c.price)).toBe(true); expect(x.total).toMatchObject({ saving: rows.reduce((t, c) => t + Number(c.saving ?? 0), 0) });
    expect(x.headline).toMatch(/^\d+ of the \d+ requests with other prices aren't for the lowest, which would cost £[\d,.]+ less\. \d+ went ahead with fewer quotes than needed, and \d+ are still waiting for quotes$/);
    const t = await ask2('Which requests are still waiting for quotes?'); expect(t.answer.found[0]!.title).toBe('Requests waiting for a decision'); expect(t.answer.text).toMatch(/: waiting for more quotes \(staff\)\./);
    const c = await ask2('Did we compare quotes this year, and take the cheapest?'); expect(c.answer.found[0]!.title).toBe('Quotes compared'); expect(c.answer.text).toContain('Northlight Displays Ltd at £1,850.00, against £1,790.00 from Brightside Media Ltd. staff: Nobody else can deliver before the opening.');
  });
  it('stops asking when a request is withdrawn or declined', async () => {
    await deliver(w.as('system'), undefined, box());
    const [a, b] = [await ask(), await ask()], post = box();
    for (const r of [a, b]) await askForQuotes(staff(), r.id, [bright], null);
    await withdraw(staff(), a.id); await expect(decideRequisition(holder(), b.id, false, 'Not this year')).rejects.toThrow(/needs 3/);
    await goWithout(staff(), b.id, 'One quote is enough here'); await decideRequisition(holder(), b.id, false, 'Not this year'); await deliver(w.as('system'), undefined, post);
    expect(post.got).toEqual([]); expect(await tasks(a.id)).toEqual([]); expect((await tasks(b.id)).map((t) => t.kind)).not.toContain('get_quotes');
  });
  it('lets the people involved gather prices, and nobody else', async () => {
    const r = await ask();
    await expect(addQuote(w.as('auditor'), r.id, { company: 'Orbit', net: 1_00 })).rejects.toThrow(/role/); await expect(goWithout(w.as('auditor'), r.id, 'Because I say so')).rejects.toThrow(/role/);
    await expect(askForQuotes({ ...staff(), userId: w.as('ceo').userId, departmentId: null }, r.id, [bright], null)).rejects.toThrow(/not found/);
    for (const who of ['holder', 'manager', 'assistant']) await addQuote(w.as(who), r.id, { company: `From ${who}`, net: 200_000 });
    await expect(addQuote(staff(), r.id, { company: 'Orbit', net: 0 })).rejects.toThrow(/more than zero/); await expect(addQuote(staff(), r.id, { company: ' ', net: 1_00 })).rejects.toThrow(/who the quote is from/); await expect(addQuote(staff(), r.id, { company: 'Orbit', net: null })).rejects.toThrow('Enter the price.');
    await expect(addQuote(staff(), r.id, { company: '', net: null, file: file('blank.txt', new TextEncoder().encode('12 widgets at the usual price')) })).rejects.toThrow(/who this quote is from/); await expect(addQuote(staff(), r.id, { company: 'Orbit', net: null, file: file('blank.txt', new TextEncoder().encode('12 widgets at the usual price')) })).rejects.toThrow(/one clear price/);
    expect(await addQuote(staff(), r.id, { company: '', net: null, file: file('orbit.pdf', quotation({ from: 'Orbit Displays', net: 176_000 })) })).toMatchObject({ company: 'Orbit Displays', price: 176_000 });
  });
});

describe('quotes where VAT is a cost', () => {
  it('compares what each one really costs', async () => {
    const w = await world({ vat: null }), c = w.as('staff');
    await saveSettings(w.as('manager'), { quotes: { count: 2, above: 0 } }); w.org.settings = { ...w.org.settings, quotes: { count: 2, above: 0 } }; const on = (who: string) => ({ ...w.as(who), org: { ...w.as(who).org, settings: w.org.settings } });
    const r = await createRequisition(on('staff'), { title: 'Posters', departmentId: w.dept('IT'), supplierId: w.supplier.small, lines: [{ description: 'Posters', qty: 1, unitPrice: 110_000, taxCode: 'O', accountId: w.acc('7100') }] });
    expect(r.short).toBe(1);
    // £1,000 with VAT on top costs more than £1,100 from somebody who charges none.
    expect(await addQuote(on('staff'), r.id, { company: 'Print Works', net: 100_000, taxCode: 'S' })).toMatchObject({ price: 120_000, withVat: true });
    expect(await quotesFor(c, r.id)).toMatchObject({ withVat: true, cheaper: null, rows: [{ price: 110_000 }, { company: 'Print Works', price: 120_000, more: 10_000 }] });
    await decideRequisition(on('holder'), r.id, true); expect(await invariants(w)).toEqual({ ok: true, why: [] }); await w.db.close();
  });
  it('works for one person on their own', async () => {
    const w = await world(), { orgId, userId } = await signUp(w.db, { name: 'Ivy Moss', email: 'ivy@moss.example', password: 'a long enough password' }, { name: 'Moss Joinery', sector: 'business', yearStartMonth: 4, settings: { alone: true } }, '2026-10-14');
    const me = async () => (await ctxFor(w.db, orgId, userId, '2026-10-14'))!;
    await saveSettings(await me(), { quotes: { count: 2, above: 0 } });
    const [d] = await w.db.q('select id from departments where org_id = $1 limit 1', [orgId]), [a] = await w.db.q("select id from accounts where org_id = $1 and code = '7100'", [orgId]), s = await saveSupplier(await me(), { name: 'Timber Yard', termsDays: 30 });
    const r = await createRequisition(await me(), { title: 'Oak', departmentId: d.id, supplierId: s, lines: [{ description: 'Oak', qty: 1, unitPrice: 50_000, taxCode: 'S', accountId: a.id }] });
    expect(r.short).toBe(1); expect((await canDecide(await me(), r.id)).ok).toBe(false);
    await addQuote(await me(), r.id, { company: 'Other Timber', net: 60_000 }); expect((await canDecide(await me(), r.id)).ok).toBe(true); expect((await decideRequisition(await me(), r.id, true)).poNumber).toBeTruthy(); await w.db.close();
  });
});

describe('reading a price', () => {
  const read = (text: string, keepsVat = false) => priceOf(readByRules(text), text, keepsVat);
  it.each([
    ['We can do this for £6,350 + VAT.', { net: 635_000, vat: 127_000 }], ['Our price is £450.50 plus VAT, delivered.', { net: 45_050, vat: 9_010 }], ['£1,200 (ex VAT) all in', { net: 120_000, vat: 24_000 }],
    ['Quotation\nSubtotal  £500.00\nVAT  £100.00\nTotal  £600.00', { net: 50_000, vat: 10_000 }], ['Quote\nTotal  £600.00\nAll prices exclude VAT', { net: 60_000, vat: 12_000 }], ['Quote\nTotal  £600.00\nWe are not registered for VAT', { net: 60_000, vat: 0 }],
  ])('takes the price from %j', (text, price) => expect(read(text)).toEqual(price));
  it.each([
    'We can do £6,350 + VAT, or £5,900 + VAT without lighting.', 'It would be £300 + VAT per day.', 'Prices start from £300 + VAT.', 'There is a deposit of £300 + VAT.', 'Delivery is free over £300 + VAT.', 'I think about six thousand.', 'Quote\nTotal  £600.00',
    'Quotation\nSubtotal  £500.00\nVAT  £90.00\nTotal  £600.00', 'Quotation\nOption A\nTotal  £600.00\nOption B\nTotal  £900.00\nExcludes VAT', 'Call me on 020 7946 0000.',
  ])('leaves %j to a person', (text) => expect(read(text)).toBeNull());
  it('takes a total by itself when all of it is a cost', () => { expect(read('Quote\nTotal  £600.00', true)).toEqual({ net: 60_000, vat: 0 }); });
  it.each([['Quotation', 'quote'], ['Our quote', 'quote'], ['Estimate', 'quote'], ['Proposal for new screens', 'quote'], ['Pro forma invoice', 'pro_forma'], ['Proforma', 'pro_forma'], ['Invoice', 'invoice'], ['Tax invoice', 'invoice'], ['Credit note', 'credit_note'], ['Quoted by Sam', 'invoice']])('calls a paper headed %j a %s', (head, kind) => expect(readByRules(`Orbit Displays  ${head}\nInvoice address  1 High Street`).kind).toBe(kind));
  it('takes an invoice for an invoice when it mentions a quote', () => { expect(readByRules('Orbit Displays  Invoice\nInvoice number INV-104\nAs quote Q-22').kind).toBe('invoice'); expect(readByRules('Orbit Displays\nQuote ref  Q-22\nInvoice number  INV-104').kind).toBe('invoice'); });
  it('leaves out a greeting and a signature, and never part of the answer', () => {
    const say = (t: string) => gist(t, 'Finlay Joinery Ltd');
    expect(say('Hi Leah,\n\nWe can make these for £5,940 plus VAT.\nDelivery is included.\n\nKind regards,\nBob Finlay\nFinlay Joinery Ltd\n01632 960123')).toBe('We can make these for £5,940 plus VAT.\nDelivery is included.');
    expect(say('Our quote is attached.\n\nFinlay Joinery Ltd')).toBe('Our quote is attached.');
    for (const whole of ['Hi Leah,\nThanks!\nWe can\'t do this one, sorry.', 'Yes we can help.\nThanks\nThe price is £100.', 'Yes we can help.\nThanks!\nFitting is not included this time.', 'Hello £500 plus VAT', 'Regards', 'Hi Leah,']) expect(say(whole).replace(/^Hi Leah,\n/, '')).toBe(whole.replace(/^Hi Leah,\n/, ''));
  });
  it('leaves out the message being answered', () => {
    for (const thread of ['On 14 Oct 2026, at 09:12, Test Ltd <post@newbooks.example> wrote:\n> £9 + VAT', 'On Wed, 14 Oct 2026 at 09:12, Test Ltd\n<post@newbooks.example> wrote:\n\n£9 + VAT', '-----Original Message-----\nFrom: Test Ltd\n£9 + VAT', 'From: Test Ltd <post@newbooks.example>\nSent: 14 October 2026 09:12\nTo: Orbit\n£9 + VAT', '________________________________\nFrom: Test Ltd\n£9 + VAT'])
      expect(ownWords(`Yes, £5 + VAT.\n\nSam\n\n${thread}`)).toBe('Yes, £5 + VAT.\n\nSam');
    expect(ownWords('> Can you?\nYes, on Monday.')).toBe('Yes, on Monday.'); expect(ownWords('On Monday we can start.\nFrom: the van')).toBe('On Monday we can start.\nFrom: the van');
  });
});
