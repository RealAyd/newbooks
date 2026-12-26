import type { Db } from '../db/client';
import { MODULES, Module, UserError } from '../context';
import { createOrganisation, departments, saveBank, saveDepartment, systemCtx } from '../org';
import { addFile, commitMigration, createProject, rehearse, saveMapping } from '../domain/migration';
import { decideJournal, periodFor, submitJournal } from '../domain/ledger';
import { decideBudget, setBudget, submitBudget } from '../domain/budgets';
import { createRequisition, decideRequisition, recordReceipt } from '../domain/purchasing';
import { approveRun, captureInvoice, decideInvoice, proposeRun, releaseRun, verifyBank } from '../domain/payables';
import { createSale } from '../domain/receivables';
import { codeLine, importStatement, StatementLine } from '../domain/banking';
import { store } from '../domain/documents';
import { saveContract } from '../domain/contracts';
import { runDepreciation } from '../domain/assets';
import { closePeriod, postAccrual, suggestAccruals } from '../domain/close';
import { finaliseVat, nextVatPeriod } from '../domain/tax';
import { academicYear, assessBursary, decideBursary, saveFund } from '../domain/education';
import { sweep } from '../domain/automation';
import { BillLine, csv, nextRef, People, plus, pounds, Story, sup, Sup, supplierBill } from './story';
import { addDays, addMonths, Day, daysBetween, fyLabel, fyOf, fyStart, showDate, showMonth, startOfMonth } from '@/lib/dates';
import { bp, lineTotal, spread, sum } from '@/lib/money';
import { vatOn } from '../domain/tax-codes';

const P = 100;
const SUPPLIERS = {
  energy: sup('Volt & Vane Energy Ltd', 'PO Box 77, Eastmere EM9 9VV', 'voltandvane', 'GB 900 0005 05', 14, 'VV-', 91204, [0.98, 0.93, 0.74]),
  catering: sup('Greenacre School Catering Ltd', '18 Orchard Way, Eastmere EM6 1GC', 'greenacre', 'GB 900 0021 21', 30, 'GSC', 2210, [0.86, 0.94, 0.82]),
  science: sup('Fenwick Scientific Ltd', '5 Bunsen Court, Tarnwick TW2 6FS', 'fenwickscientific', 'GB 900 0022 22', 30, 'FS-', 8841, [0.84, 0.90, 0.97]),
  exams: sup('Oakridge Awarding Body', '90 Assembly Road, Eastmere EM1 4OA', 'oakridgeawarding', 'GB 900 0023 23', 30, 'OAB', 55120, [0.93, 0.88, 0.93]),
  cover: sup('Bright Start Supply Teaching Ltd', '2 Register House, Tarnwick TW1 2BS', 'brightstartsupply', 'GB 900 0024 24', 14, 'BST', 3380, [0.99, 0.91, 0.80]),
  grounds: sup('Parkside Grounds Care Ltd', '1 The Lodge, Tarnwick TW9 5PG', 'parksidegrounds', 'GB 900 0025 25', 30, 'PG-', 640, [0.88, 0.93, 0.80]),
};
type S = keyof typeof SUPPLIERS;

/** An academy trust in England: grants, restricted funds, bursaries and a September year. */
export async function beacon(db: Db, today: Day, people: People): Promise<void> {
  // Always at least three months of the year to look at, so in the autumn it carries on from the year before.
  const S0 = fyStart(fyOf(addMonths(today, -3), 9), 9), cut = addDays(S0, -1), book: Record<S, Sup> = structuredClone(SUPPLIERS);
  const months = (+today.slice(0, 4) - +S0.slice(0, 4)) * 12 + +today.slice(5, 7) - +S0.slice(5, 7);
  await db.q("select set_config('newbooks.now', $1, true)", [`${S0} 08:00:00+00`]);
  const org = await createOrganisation(db, { name: 'Beacon Learning Trust', sector: 'academy', yearStartMonth: 9, vatNumber: 'GB 900 0200 20', companyNumber: '99023456', address: 'Beacon Hill\nEastmere EM5 2BT', email: 'finance@beacontrust.example', settings: { demo: true, hourlyCost: 2200 },
    // Teachers' Pensions and local government pensions go by salary bands that NewBooks doesn't hold, so a payroll bureau pays the staff and the trust posts its journal.
    modules: (Object.keys(MODULES) as Module[]).filter((m) => m !== 'payroll') }, S0);
  const s = new Story(db, org, S0, today, people), sys = systemCtx(db, org, S0);
  const gen = (await departments(sys))[0].id;
  await saveDepartment(sys, { code: 'CEN', name: 'Central services' }, gen);
  const dept: Record<string, string> = { CEN: gen };
  for (const [code, name] of [['SCI', 'Science'], ['HUM', 'Humanities'], ['SIX', 'Sixth form'], ['EST', 'Estates and catering']]) dept[code] = await saveDepartment(sys, { code, name });
  const at = (n: string) => `${n}@beacontrust.example`;
  await s.join('naomi', 'Naomi Field', at('naomi'), 'finance_manager', { limit: 250_000 * P });
  await s.join('kwame', 'Kwame Boateng', at('kwame'), 'management_accountant');
  await s.join('tessa', 'Tessa Lowe', at('tessa'), 'finance_assistant');
  await s.join('ruth', 'Dr Ruth Adeyemi', at('ruth'), 'ceo', { limit: 500_000 * P });
  await s.join('owen', 'Owen Hart', at('owen'), 'budget_holder', { departmentId: dept.SCI, limit: 5_000 * P });
  await s.join('ellie', 'Ellie Frost', at('ellie'), 'staff', { departmentId: dept.SCI });
  await s.join('rowan', 'Rowan Pike', 'rowan@pikerowan.example', 'practice_accountant');
  const acc = Object.fromEntries((await s.q('select code, id from accounts where org_id = $1', [org.id])).map((a) => [a.code, a.id])) as Record<string, string>;
  const current = (await s.q("select b.id from bank_accounts b join accounts a on a.id = b.account_id where b.org_id = $1 and a.code = '1200'", [org.id]))[0].id as string;
  await saveBank(sys, current, { name: 'Trust current account', sortCode: '00-00-14', accountNumber: '00051180' });
  const fund = {} as Record<'GAG' | 'PP' | 'BUR' | 'OWN', string>;
  fund.GAG = await saveFund(sys, { code: 'GAG', name: 'General annual grant', restricted: true, purpose: 'The running costs of the trust\'s schools' });
  fund.PP = await saveFund(sys, { code: 'PP', name: 'Pupil premium', restricted: true, purpose: 'Raising the attainment of disadvantaged pupils' });
  fund.BUR = await saveFund(sys, { code: 'BUR', name: '16 to 19 bursary fund', restricted: true, purpose: 'Helping students aged 16 to 19 with the costs of staying in education' });
  fund.OWN = await saveFund(sys, { code: 'OWN', name: 'Unrestricted funds', restricted: false, purpose: 'Lettings and other income the trust raises itself' });
  const ready = plus(s.month(0, 1), 2), day = (i: number, d: number) => { const x = s.month(i, d); return i === 0 && d > 1 && x < ready ? ready : x; };

  // Budgets
  const grossBy: Record<string, number> = { SCI: 51_400, HUM: 57_900, SIX: 21_600, EST: 9_300, CEN: 16_800 };
  const flat = (v: number) => Array<number>(12).fill(v * P), only = (m: Record<number, number>) => Array.from({ length: 12 }, (_, i) => (m[i] ?? 0) * P);
  const warm = [820, 990, 1_240, 1_310, 1_390, 1_300, 1_120, 900, 780, 700, 610, 580].map((v) => v * 10 * P);
  s.on(day(0, 1), '09:10', async () => {
    const rows: [string, string, number[]][] = [
      ['7020', 'EST', warm], ['5130', 'EST', flat(13_800)], ['7030', 'EST', flat(2_300)], ['5110', 'SIX', only({ 2: 9_400, 5: 41_000 })], ['5120', 'SIX', flat(2_250)], ['5100', 'SCI', flat(1_900)], ['5100', 'HUM', flat(900)], ['6050', 'SCI', flat(1_800)], ['7500', 'CEN', flat(60)], ['8000', 'CEN', flat(1_300)],
      ['4100', 'CEN', flat(256_000)], ['4110', 'CEN', only({ 0: 28_600, 3: 28_600, 7: 28_600, 10: 28_600 })], ['4120', 'SIX', only({ 0: 18_000, 7: 9_000 })], ['4130', 'EST', flat(1_170)],
      ...Object.entries(grossBy).flatMap(([d, v]): [string, string, number[]][] => [['6000', d, flat(v)], ['6010', d, flat(Math.round(v * 0.116))], ['6020', d, flat(Math.round(v * 0.25))]]),
    ];
    for (const [a, d, m] of rows) for (const fy of [fyOf(S0, 9), fyOf(S0, 9) + 1]) await setBudget(s.as('kwame'), fy, acc[a], dept[d], m);
    await submitBudget(s.as('kwame'), fyOf(S0, 9));
  });
  s.on(day(0, 1), '15:40', () => decideBudget(s.as('naomi'), fyOf(S0, 9), true));

  // Opening balances, then the reserves are split between the funds they belong to.
  const ASSETS: [string, string, number, number, number, string][] = [['Science laboratory refit', '0010', 96_000, 120, 36, 'North site'], ['Student laptops (60)', '0020', 24_000, 48, 12, 'Library']];
  const written = (c: number, life: number, n: number) => sum(spread(c * P, life).slice(0, n), (x) => x);
  const TB: [string, string, number][] = [
    ...ASSETS.flatMap(([n, a, c, life, m]): [string, string, number][] => [[a, `${n}, cost`, c * P], [String(+a + 1).padStart(4, '0'), `${n}, depreciation`, -written(c, life, m)]]),
    ['1200', 'Current account', 214_300_00], ['1210', 'Reserve account', 260_000_00], ['2210', 'PAYE and National Insurance', -46_700_00], ['2220', 'Pension contributions', -48_900_00],
  ];
  TB.push(['3100', 'Funds brought forward', -sum(TB, (t) => t[2])]);
  let move = '';
  const supplier = {} as Record<S, string>, customer: Record<string, string> = {};
  s.on(day(0, 1), '10:00', async () => {
    const k = s.as('kwame');
    move = await createProject(k, { name: 'Move from SchoolBooks', source: 'SchoolBooks', cutover: cut });
    await addFile(k, move, 'trial_balance', 'Trial balance.csv', csv(['Code', 'Name', 'Debit', 'Credit'], TB.map(([c, n, v]) => [c, n, v > 0 ? pounds(v) : '', v < 0 ? pounds(-v) : ''])));
    await addFile(k, move, 'suppliers', 'Suppliers.csv', csv(['Name', 'Email', 'Address', 'VAT number', 'Terms days', 'Sort code', 'Account number'], Object.values(book).map((x, i) => [x.name, x.mail, x.address, x.vat, x.terms, `00-00-${40 + i}`, `000${61200 + i * 41}`])));
    await addFile(k, move, 'customers', 'Customers.csv', csv(['Name', 'Email', 'Address', 'Terms days'], [['Tarnwick Gymnastics Club', 'treasurer@tarngym.example', '4 Vault Street, Tarnwick TW3 3TG', 30], ['Eastmere Community Choir', 'bookings@eastmerechoir.example', '11 Chapel Row, Eastmere EM2 8EC', 14]]));
    await addFile(k, move, 'assets', 'Assets.csv', csv(['Name', 'Account', 'Acquired', 'Cost', 'Depreciation', 'Life months', 'Location'], ASSETS.map(([n, a, c, life, m, where]) => [n, a, showDate(addMonths(S0, -m)), c.toFixed(2), pounds(written(c, life, m)), life, where])));
    await saveMapping(k, move, Object.fromEntries(TB.map(([c]) => [c, c])));
    const r = await rehearse(k, move);
    if (!r.passed) throw new Error(JSON.stringify(r.checks.filter((c) => c.state === 'fail')));
    await commitMigration(k, move);
    for (const [key, v] of Object.entries(book)) supplier[key as S] = (await s.q('select id from suppliers where org_id = $1 and name = $2', [org.id, v.name]))[0].id;
    for (const c of await s.q('select id, name from customers where org_id = $1', [org.id])) customer[c.name.includes('Choir') ? 'choir' : 'gym'] = c.id;
    for (const id of Object.values(supplier)) await verifyBank(s.as('naomi'), id, 'Called the number on their last statement');
    await s.q('update assets set department_id = $2 where org_id = $1', [org.id, dept.CEN]);
    const reserves = -TB[TB.length - 1][2], bur = 2_140_00, pp = 6_300_00, own = 41_800_00;
    const j = await submitJournal(k, { date: s.day, description: 'Split the funds brought forward between restricted and unrestricted', lines: [{ accountId: acc['3100'], debit: reserves }, ...([['GAG', reserves - bur - pp - own], ['PP', pp], ['BUR', bur], ['OWN', own]] as ['GAG', number][]).map(([f, v]) => ({ accountId: acc['3100'], fundId: fund[f], credit: v }))] });
    await decideJournal(s.as('naomi'), j.id, true);
    await saveContract(k, { title: 'School meals', supplierId: supplier.catering, ownerId: s.as('kwame').userId!, departmentId: dept.EST, start: addMonths(S0, -12), end: addDays(addMonths(S0, 24), -1), noticeDays: 90, autoRenews: false, annualValue: 165_600 * P });
    await saveContract(k, { title: 'Grounds maintenance', supplierId: supplier.grounds, ownerId: s.as('kwame').userId!, departmentId: dept.EST, start: addMonths(S0, -24), end: addDays(addMonths(today, 4), -1) > S0 ? addDays(addMonths(today, 4), -1) : addMonths(S0, 12), noticeDays: 60, autoRenews: true, annualValue: 27_600 * P });
  });

  // Bills, coded to the fund that pays for them
  const line: StatementLine[] = [], pay = (d: Day, description: string, amount: number) => { line.push({ date: d, description, amount }); };
  const bill = (when: Day, k: S, d: string, f: keyof typeof fund, code: string, lines: BillLine[], leave = false) => s.on(when, '08:30', async () => {
    const ref = nextRef(book[k]), t = s.as('tessa');
    const doc = await store(t, { name: `${ref}.pdf`, bytes: supplierBill(book[k], { name: org.name, lines: ['Beacon Hill', 'Eastmere EM5 2BT'] }, { ref, date: s.day, lines }) });
    const ls = lines.map(([description, qty, unitPrice, rate = 20]) => { const net = lineTotal(qty, unitPrice), taxCode = rate === 20 ? 'S' : rate === 5 ? 'R' : 'E'; return { description, qty, unitPrice, net, vat: vatOn(net, taxCode), taxCode, accountId: acc[code], departmentId: dept[d], fundId: fund[f] }; });
    const i = await captureInvoice(t, { kind: 'invoice', supplierId: supplier[k], supplierRef: ref, invoiceDate: s.day, departmentId: dept[d], lines: ls, vat: sum(ls, (l) => l.vat), gross: sum(ls, (l) => l.net + l.vat), source: 'upload', documentId: doc.id });
    if (!leave) s.on(plus(s.day, 1), '11:00', () => sign(i.id));
  });
  async function sign(id: string): Promise<void> {
    const [t] = await s.q("select assignee_id from tasks where entity_id = $1 and kind = 'approve_invoice' and status = 'open'", [id]);
    if (!t) return;
    await decideInvoice(t.assignee_id ? s.byUser(t.assignee_id) : s.as('naomi'), id, true);
    s.on(plus(s.day, 1), '11:00', () => sign(id));
  }
  pay(day(0, 22), 'HMRC PAYE', -46_700_00); pay(day(0, 19), 'TEACHERS PENSIONS', -48_900_00);
  for (let i = 0; i <= months; i++) {
    const start = addMonths(S0, i), k = +start.slice(5, 7), n = (k + 3) % 12, m = showMonth(start), term = ![7, 8].includes(k);
    pay(day(i, 3), 'DFE GENERAL ANNUAL GRANT', 256_000 * P);
    if ([0, 3, 7, 10].includes(n)) pay(day(i, 9), 'DFE PUPIL PREMIUM', 28_600 * P);
    if (n === 0) pay(day(i, 10), 'DFE 16 TO 19 BURSARY', 18_000 * P);
    if (n === 7) pay(day(i, 10), 'DFE 16 TO 19 BURSARY', 9_000 * P);
    pay(day(i, 28), 'ACCOUNT CHARGES', -58_40);
    bill(day(i, 6), 'grounds', 'EST', 'GAG', '7030', [[`Grounds maintenance, ${m}`, 1, 2_300 * P]]);
    // It has been a cold autumn, and the boilers are old.
    bill(day(i, 12), 'energy', 'EST', 'GAG', '7020', [[`Electricity and gas, ${m}`, 1, bp(warm[n], n >= 2 && n <= 5 ? 11_350 : 10_100)]]);
    if (term) bill(day(i, 20), 'catering', 'EST', 'GAG', '5130', [[`School meals, ${m}`, 1, 13_800 * P]]);
    if (term && n % 2 === 0) bill(day(i, 15), 'cover', 'SCI', n % 4 === 0 ? 'PP' : 'GAG', '6050', [['Supply teacher, day', n === 2 ? 14 : 8, 172 * P]]);
    if (n === 2) bill(day(i, 17), 'exams', 'SIX', 'GAG', '5110', [['Autumn examination entries', 188, 50 * P, 0]]);
    if (n === 5) bill(day(i, 17), 'exams', 'SIX', 'GAG', '5110', [['Summer examination entries', 836, 49 * P, 0]]);
    for (const [who, what, price] of [['gym', 'Sports hall hire', 850], ['choir', 'Main hall hire', 320]] as const) if (term) s.on(day(i, 8), '14:00', async () => {
      const r = await createSale(s.as('tessa'), { customerId: customer[who], date: s.day, lines: [{ description: `${what}, ${m}`, qty: 1, unitPrice: price * P, taxCode: 'E', accountId: acc['4130'], departmentId: dept.EST, fundId: fund.OWN }] });
      pay(plus(addDays(s.day, who === 'gym' ? 33 : 12), 1), `${who === 'gym' ? 'TARNWICK GYMNASTICS' : 'EASTMERE COMMUNITY CHOIR'} ${r.number}`, price * P);
    });
    // Payroll by department
    const total = sum(Object.values(grossBy), (v) => v) * P, taxed = bp(total, 1_700), own = bp(total, 900), net = total - taxed - own;
    const ni = Object.fromEntries(Object.entries(grossBy).map(([d, v]) => [d, bp(v * P, 1_160)])), pen = Object.fromEntries(Object.entries(grossBy).map(([d, v]) => [d, bp(v * P, 2_500)]));
    const er = sum(Object.values(ni), (v) => v), pn = sum(Object.values(pen), (v) => v);
    s.on(day(i, 22), '10:00', async () => {
      const cost = (a: string, by: Record<string, number>, x = 1) => Object.entries(by).map(([d, v]) => ({ accountId: acc[a], departmentId: dept[d], fundId: fund.GAG, debit: v * x }));
      const j = await submitJournal(s.as('kwame'), { date: s.day, description: `Payroll for ${m}`, lines: [...cost('6000', grossBy, P), ...cost('6010', ni), ...cost('6020', pen), { accountId: acc['2230'], fundId: fund.GAG, credit: net }, { accountId: acc['2210'], fundId: fund.GAG, credit: taxed + er }, { accountId: acc['2220'], fundId: fund.GAG, credit: own + pn }] });
      s.on(plus(s.day, 1), '09:30', () => decideJournal(s.as('naomi'), j.id, true));
    });
    pay(day(i, 26), 'BACS PAYROLL', -net); pay(day(i + 1, 22), 'HMRC PAYE', -(taxed + er)); pay(day(i + 1, 19), 'TEACHERS PENSIONS', -(own + pn));
  }
  s.on(s.back(3), '08:30', async () => undefined);
  bill(s.back(3), 'science', 'SCI', 'GAG', '5100', [['Glassware for practical exams', 1, 640 * P]], true);

  // Science orders, one of them due this week
  const buy = (when: Day, title: string, items: [string, number, number][], arrives: Day | null) => s.on(when, '09:45', async () => {
    const r = await createRequisition(s.as('ellie'), { title, neededBy: arrives ?? plus(today, 3), departmentId: dept.SCI, supplierId: supplier.science, receiverId: s.as('ellie').userId, lines: items.map(([description, qty, unitPrice]) => ({ description, qty, unitPrice, taxCode: 'S', accountId: acc['5100'], fundId: fund.GAG })) });
    s.on(plus(s.day, 1), '12:15', async () => {
      const d = await decideRequisition(s.as('owen'), r.id, true);
      if (!arrives || !d.poId) return;
      s.on(arrives, '10:30', async () => {
        await recordReceipt(s.as('ellie'), d.poId!, (await s.q('select id, qty from po_lines where po_id = $1 order by line_no', [d.poId])).map((l) => ({ poLineId: l.id, qty: l.qty })));
        s.on(plus(s.day, 1), '08:50', async () => {
          const ref = nextRef(book.science), t = s.as('tessa'), ls = items.map(([description, qty, unitPrice]) => { const net = lineTotal(qty, unitPrice); return { description, qty, unitPrice, net, vat: vatOn(net, 'S'), taxCode: 'S', fundId: fund.GAG }; });
          const doc = await store(t, { name: `${ref}.pdf`, bytes: supplierBill(book.science, { name: org.name, lines: ['Beacon Hill', 'Eastmere EM5 2BT'] }, { ref, date: s.day, po: d.poNumber, lines: items }) });
          await captureInvoice(t, { kind: 'invoice', supplierId: supplier.science, supplierRef: ref, invoiceDate: s.day, poNumber: d.poNumber, lines: ls, vat: sum(ls, (l) => l.vat), gross: sum(ls, (l) => l.net + l.vat), source: 'upload', documentId: doc.id });
        });
      });
    });
  });
  buy(day(0, 14), 'Microscopes for year 12', [['Compound microscope', 6, 214_00]], day(0, 25));
  buy(day(1, 13), 'Chemicals and consumables', [['Practical chemistry pack', 12, 86_50], ['Nitrile gloves, box', 40, 6_20]], day(1, 23));
  buy(s.back(9), 'Data loggers', [['Data logger with sensors', 5, 268_00]], null);

  // Bursaries: need first, then an award, then a second person's approval
  const award = (when: Day, student: string, category: 'vulnerable' | 'discretionary', needs: [string, number][], amount: number, why: string, decide: boolean | null) => s.on(when, '13:30', async () => {
    const id = await assessBursary(s.as('kwame'), { studentRef: student, category, year: academicYear(s.day), assessment: why, needs: needs.map(([what, v]) => ({ what, amount: v * P })), award: amount * P, fundId: fund.BUR });
    if (decide === null) return;
    s.on(plus(s.day, 2), '15:00', () => decideBursary(s.as('naomi'), id, decide));
    if (decide) pay(plus(s.day, 5), 'BURSARY PAYMENTS', -amount * P);
  });
  award(day(0, 21), 'S24017', 'vulnerable', [['Travel, 38 weeks', 760], ['Books and equipment', 240], ['Meals on study days', 380]], 1_200, 'In local authority care. Saw the letter from the social worker, and costed travel from the bus timetable.', true);
  award(day(0, 23), 'S24031', 'discretionary', [['Travel, 38 weeks', 570], ['Art materials', 130]], 650, 'Household receives universal credit. Saw the last three statements and the course kit list.', true);
  award(day(1, 6), 'S24044', 'vulnerable', [['Laptop', 420], ['Travel, 34 weeks', 510]], 930, 'Care leaver living independently. Saw confirmation from the leaving care team. No laptop at home.', true);
  award(day(1, 15), 'S24052', 'discretionary', [['University open day travel', 145]], 145, 'Family income below the limit in the bursary policy. Saw the P60 and train fares for two visits.', true);
  award(s.back(4), 'S24060', 'discretionary', [['Travel, 26 weeks', 390], ['Work boots and overalls', 95]], 485, 'Started in November. Household receives universal credit. Saw the statement and the course kit list.', null);

  // The bank, payment runs, daily round and month end
  const CODE: [string, string, string | null, keyof typeof fund | null][] = [['HMRC PAYE', '2210', null, 'GAG'], ['TEACHERS PENSIONS', '2220', null, 'GAG'], ['BACS PAYROLL', '2230', null, 'GAG'], ['DFE GENERAL ANNUAL GRANT', '4100', 'CEN', 'GAG'], ['DFE PUPIL PREMIUM', '4110', 'CEN', 'PP'], ['DFE 16 TO 19 BURSARY', '4120', 'SIX', 'BUR'], ['ACCOUNT CHARGES', '7500', 'CEN', 'GAG'], ['BURSARY PAYMENTS', '2120', null, 'BUR'], ['HMRC VAT', '2202', null, null]];
  const load = async () => {
    const now = line.filter((l) => l.date < s.day).sort((a, b) => a.date.localeCompare(b.date));
    for (const l of now) line.splice(line.indexOf(l), 1);
    if (now.length) await importStatement(s.as('tessa'), current, now);
    for (const t of await s.q('select id, description from bank_transactions where org_id = $1 and journal_id is null and suggestion is null order by date', [org.id])) {
      const c = CODE.find(([text]) => t.description.includes(text)), [open] = await s.q('select 1 from bank_transactions where id = $1 and journal_id is null', [t.id]);
      if (!c || !open) continue;
      const [rule] = await s.q('select 1 from bank_rules where org_id = $1 and contains = $2', [org.id, c[0]]);
      await codeLine(s.as('tessa'), t.id, { accountId: acc[c[1]], departmentId: c[2] ? dept[c[2]] : null, fundId: c[3] ? fund[c[3]] : null, remember: rule ? undefined : c[0] });
    }
  };
  for (let i = 0; i <= months; i++) {
    const when = day(i, 21);
    if (when < s.back(2)) s.on(plus(when, -1), '14:00', async () => {
      let r: { id: string };
      try { r = await proposeRun(s.as('tessa'), when, current, addDays(when, 30)); } catch (e) { if (e instanceof UserError) return; throw e; }
      s.on(s.day, '16:20', () => approveRun(s.as('naomi'), r.id));
      s.on(when, '09:15', async () => { await releaseRun(s.as('tessa'), r.id); for (const p of await s.q('select number, amount from payments where run_id = $1', [r.id])) pay(plus(s.day, 1), `FASTER PAYMENT ${p.number}`, -p.amount); });
    });
  }
  for (let d = plus(ready, 2); d < today; d = plus(d, 1)) {
    const w = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (w === 5) s.on(d, '16:30', load);
    if (w === 2 || daysBetween(d, today) <= 21) s.on(d, '07:10', () => sweep(s.system));
  }
  s.on(s.back(1), '09:10', load);
  for (let i = 0; i + 2 <= months; i++) {
    const when = day(i + 1, 10);
    s.on(when, '09:00', load);
    s.on(when, '10:00', async () => { const p = await periodFor(s.as('kwame'), addMonths(S0, i)); await runDepreciation(s.as('kwame'), p.id); for (const a of await suggestAccruals(s.as('kwame'), p)) await postAccrual(s.as('kwame'), p.id, a.key); });
    s.on(when, '16:00', async () => closePeriod(s.as('naomi'), (await periodFor(s.system, addMonths(S0, i))).id));
    if (i % 3 === 2) s.on(day(i + 1, 18), '11:00', async () => {
      const v = await nextVatPeriod(s.as('kwame')); await finaliseVat(s.as('kwame'), v.start, v.end);
      const [r] = await s.q('select boxes from vat_returns where org_id = $1 order by end_date desc limit 1', [org.id]);
      pay(plus(s.day, 12), 'HMRC VAT', -r.boxes.box5);
    });
  }
  await s.play();
}

/** A practice's new client with one person running it, part way through rehearsing its move. One invoice is missing from the old system's list. */
export async function hollin(db: Db, today: Day, people: People): Promise<void> {
  const when = plus(today, -3), cut = addDays(startOfMonth(when), -1);
  await db.q("select set_config('newbooks.now', $1, true)", [`${when} 08:00:00+00`]);
  const org = await createOrganisation(db, { name: 'Hollin Bakery Ltd', sector: 'business', yearStartMonth: +addDays(cut, 1).slice(5, 7), vatNumber: 'GB 900 0300 30', companyNumber: '99034567', address: '7 Market Hill\nTarnwick TW1 5HB', email: 'accounts@hollinbakery.example', settings: { demo: true, alone: true } }, when);
  const s = new Story(db, org, when, today, people), d = (n: number) => showDate(addDays(cut, -n));
  await s.join('martha', 'Martha Hollin', 'martha@hollinbakery.example', 'finance_director', { limit: 1_000_000 * P });
  await s.join('rowan', 'Rowan Pike', 'rowan@pikerowan.example', 'practice_accountant');
  const TB: [string, string, string, number][] = [
    ['0040', 'Ovens and mixers', '0040', 38_400_00], ['0041', 'Ovens and mixers depreciation', '0041', -14_400_00], ['1100', 'Trade debtors', '1100', 6_214_50], ['1200', 'Bank', '1200', 21_872_35], ['2100', 'Trade creditors', '2100', -5_486_20], ['2201', 'VAT', '2202', -3_940_11],
    ['3000', 'Share capital', '3000', -100_00], ['4000', 'Bread and cakes', '4000', -318_260_00], ['5000', 'Flour and ingredients', '5000', 104_310_00], ['7000', 'Wages', '6000', 128_400_00], ['7100', 'Shop rent', '7000', 24_000_00], ['7200', 'Gas and electric', '7020', 16_905_00], ['7500', 'Sundries', '7600', 3_118_40],
  ];
  TB.push(['3200', 'Profit brought forward', '3100', -sum(TB, (t) => t[3])]);
  s.on(when, '10:30', async () => {
    const r = s.as('rowan'), id = await createProject(r, { name: 'Move from ShopLedger', source: 'ShopLedger', cutover: cut });
    await addFile(r, id, 'trial_balance', 'Trial balance.csv', csv(['Code', 'Name', 'Debit', 'Credit'], TB.map(([c, n, , v]) => [c, n, v > 0 ? pounds(v) : '', v < 0 ? pounds(-v) : ''])));
    await addFile(r, id, 'suppliers', 'Suppliers.csv', csv(['Name', 'Email', 'Terms days'], [['Millstone Flour Ltd', 'accounts@millstone.example', 30], ['Dale Dairy Ltd', 'accounts@daledairy.example', 14], ['Corner Packaging Ltd', 'accounts@cornerpackaging.example', 30]]));
    await addFile(r, id, 'customers', 'Customers.csv', csv(['Name', 'Email', 'Terms days'], [['Harbour Hotels Ltd', 'payments@harbour.example', 30], ['Quayside Coffee Roasters Ltd', 'payments@quayside.example', 30]]));
    // The trial balance says £5,486.20. The list is £612.00 short, because one invoice from Corner Packaging is missing.
    await addFile(r, id, 'open_ap', 'Unpaid bills.csv', csv(['Supplier', 'Reference', 'Date', 'Due date', 'Amount', 'Type'], [['Millstone Flour Ltd', 'MF-9917', d(18), d(-12), '3120.00', 'invoice'], ['Dale Dairy Ltd', 'DD4471', d(9), d(-5), '1754.20', 'invoice']]));
    await addFile(r, id, 'open_ar', 'Unpaid sales.csv', csv(['Customer', 'Reference', 'Date', 'Due date', 'Amount', 'Type'], [['Harbour Hotels Ltd', 'HB-2207', d(21), d(-9), '4014.50', 'invoice'], ['Quayside Coffee Roasters Ltd', 'HB-2211', d(12), d(-18), '2200.00', 'invoice']]));
    await addFile(r, id, 'assets', 'Equipment.csv', csv(['Name', 'Account', 'Acquired', 'Cost', 'Depreciation', 'Life months', 'Location'], [['Deck oven', '0040', showDate(addMonths(addDays(cut, 1), -36)), '28800.00', '10800.00', 96, 'Bakehouse'], ['Spiral mixer', '0040', showDate(addMonths(addDays(cut, 1), -36)), '9600.00', '3600.00', 96, 'Bakehouse']]));
    await saveMapping(r, id, Object.fromEntries(TB.map(([c, , to]) => [c, to])));
    await rehearse(r, id);
  });
  await s.play();
}

/** A joinery business that is about to leave Xero. Its move has been started and nothing has been read yet, so whoever looks can do that themselves. */
export async function fernhill(db: Db, today: Day, people: People): Promise<void> {
  // The books are closed at the end of the month before the one the move was started in, which on the first of a month isn't last month.
  const when = plus(today, -1), cut = addDays(startOfMonth(when), -1);
  await db.q("select set_config('newbooks.now', $1, true)", [`${when} 08:00:00+00`]);
  const org = await createOrganisation(db, { name: 'Fernhill Joinery Ltd', sector: 'business', yearStartMonth: 4, vatNumber: 'GB 900 0400 40', companyNumber: '99045678', address: 'The Old Sawmill\nFernhill FH2 8JN', email: 'office@fernhilljoinery.example', settings: { demo: true, alone: true } }, when);
  const s = new Story(db, org, when, today, people);
  await s.join('owen', 'Owen Fern', 'owen@fernhilljoinery.example', 'finance_director', { limit: 1_000_000 * P });
  await s.join('rowan', 'Rowan Pike', 'rowan@pikerowan.example', 'practice_accountant');
  s.on(when, '16:10', async () => { await createProject(s.as('owen'), { name: 'Move from Xero', source: 'Xero', cutover: cut }); });
  await s.play();
}
