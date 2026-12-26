import type { Db } from '../db/client';
import { UserError } from '../context';
import { createOrganisation, departments, saveBank, saveDepartment, saveSettings, systemCtx } from '../org';
import { addFile, attachEvidence, commitMigration, createProject, FileKind, rehearse, saveMapping } from '../domain/migration';
import { decideJournal, periodFor, submitJournal } from '../domain/ledger';
import { decideBudget, decideTransfer, requestTransfer, setBudget, submitBudget } from '../domain/budgets';
import { createRequisition, decideRequisition, recordReceipt } from '../domain/purchasing';
import { addQuote, askForQuotes, goWithout } from '../domain/quotes';
import { approveRun, decideInvoice, proposeRun, recodeInvoice, releaseRun, saveSupplier, verifyBank } from '../domain/payables';
import { createSale, saveCustomer, setSaleDispute } from '../domain/receivables';
import { rateFor, revaluationDue, revalue, saveCurrencies, tendRates } from '../domain/currencies';
import { countOf, enterCount, handOver, itemOf, postCount, saveItem, startCount } from '../domain/stock';
import { codeLine, importStatement, receiveLine, StatementLine } from '../domain/banking';
import { afterAgreeing, bankLink, connectBank, fetchFeeds, placeFeed } from '../domain/feeds';
import { meanwhile } from '../connect/practice';
import { type PracticeBank, happen } from '../connect/practice/bank-feed';
import { receive, sendDraft } from '../domain/mail';
import { sweep } from '../domain/automation';
import { postAdvance, shareOut, suggestAdvance } from '../domain/advance';
import { addAsset, runDepreciation, verifyAsset } from '../domain/assets';
import { saveScenario } from '../domain/scenarios';
import { closePeriod, postAccrual, suggestAccruals } from '../domain/close';
import { finaliseVat, nextVatPeriod } from '../domain/tax';
import { askHmrc, connectVat, fileVat } from '../domain/vat-filing';
import { agree, desk } from './practice';
import { saveCompany, saveOfficer } from '../domain/company';
import { saveTaxQuestions } from '../domain/ct-return';
import { beginAccounts, made, postDeferred, postTax, saveBefore, saveQuestions } from '../domain/yearly';
import { answerRequest, closeRequest, createRequest } from '../domain/auditing';
import { Bill, BillLine as L, People, Sup, csv, nextRef, plus, pounds, Story, sup, supplierBill, supplierQuote } from './story';
import { ratesKnown, staff } from './staff';
import { paper } from '@/lib/pdf';
import { addDays, addMonths, Day, daysBetween, showDate, showMonth, startOfMonth } from '@/lib/dates';
import { toPounds } from '@/lib/currency';
import { bp, lineTotal, money, spread, sum } from '@/lib/money';

const P = 100;
/** Everyone and everything here is invented. The domains can't receive mail and the VAT numbers fail HMRC's check digits. */
const SUPPLIERS = {
  northlight: sup('Northlight Displays Ltd', '4 Canal Street, Tarnwick TW1 4AB', 'northlight', 'GB 900 0001 01', 30, 'ND-', 1988, [0.85, 0.87, 0.96]),
  kestrel: sup('Kestrel Cloud Software Ltd', '21 Signal House, Eastmere EM1 2KC', 'kestrel', 'GB 900 0002 02', 14, 'KC', 40117, [0.80, 0.93, 0.95]),
  meridian: sup('Meridian Property Partners LLP', '2 Assembly Rooms, Tarnwick TW1 1AA', 'meridian', 'GB 900 0003 03', 14, 'MP/', 6021, [0.93, 0.90, 0.84]),
  brightway: sup('Brightway Cleaning Ltd', '60 Mill Road, Tarnwick TW3 8PL', 'brightway', 'GB 900 0004 04', 30, 'BW', 7730, [0.83, 0.94, 0.87]),
  volt: sup('Volt & Vane Energy Ltd', 'PO Box 77, Eastmere EM9 9VV', 'voltandvane', 'GB 900 0005 05', 14, 'VV-', 88301, [0.98, 0.93, 0.74]),
  ashdown: sup('Ashdown Timber & Board Ltd', 'Ashdown Wharf, Tarnwick TW5 6TB', 'ashdown', 'GB 900 0006 06', 30, 'AT-', 5533, [0.94, 0.88, 0.80]),
  copperline: sup('Copperline Electrical Ltd', '8 Substation Lane, Tarnwick TW4 9CE', 'copperline', 'GB 900 0007 07', 30, 'CE-', 1002, [0.97, 0.87, 0.80]),
  finlay: sup('Finlay Joinery Ltd', '3 Sawpit Yard, Eastmere EM4 3FJ', 'finlay', 'GB 900 0008 08', 30, 'FJ-', 318, [0.90, 0.92, 0.84]),
  castleton: sup('Castleton Flooring Ltd', '115 Station Road, Tarnwick TW2 7CF', 'castleton', 'GB 900 0009 09', 30, 'CF', 22041, [0.88, 0.86, 0.92]),
  sternhaul: sup('Sternhaul Tool Hire Ltd', '12 Foundry Yard, Tarnwick TW4 2BD', 'sternhaul', 'GB 900 0010 10', 30, 'SH', 9040, [0.99, 0.88, 0.78]),
  swift: sup('Swift Fibre Telecom Ltd', '9 Exchange Court, Eastmere EM2 5SF', 'swiftfibre', 'GB 900 0011 11', 14, 'SF', 300412, [0.83, 0.90, 0.98]),
  pike: sup('Pike & Rowan LLP', '40 Chantry Lane, Tarnwick TW1 3PR', 'pikerowan', 'GB 900 0012 12', 30, 'PR-', 2204, [0.90, 0.90, 0.92]),
  fairholm: sup('Fairholm Insurance Brokers Ltd', '17 Market Place, Eastmere EM1 7FH', 'fairholm', 'GB 900 0013 13', 30, 'FI', 5518, [0.86, 0.90, 0.95]),
  stonebridge: sup('Stonebridge Building Services Ltd', '77 Quarry Road, Tarnwick TW6 2SB', 'stonebridge', 'GB 900 0014 14', 30, 'SB-', 731, [0.91, 0.89, 0.86]),
  larder: sup('The Larder Catering Co Ltd', '5 Quayside, Eastmere EM3 1LC', 'thelarder', 'GB 900 0015 15', 30, 'LC-', 412, [0.98, 0.89, 0.90]),
  hollis: sup('Hollis Recruitment Ltd', '30 Assembly Street, Tarnwick TW1 6HR', 'hollis', 'GB 900 0016 16', 14, 'HR', 6640, [0.88, 0.94, 0.94]),
  inkwell: sup('Inkwell Office Supplies Ltd', '14 Penny Lane, Tarnwick TW2 2IK', 'inkwell', 'GB 900 0017 17', 30, 'IO', 71120, [0.93, 0.93, 0.80]),
  penrose: sup('Penrose Legal LLP', '1 Chancery Row, Eastmere EM1 9PL', 'penroselegal', 'GB 900 0018 18', 30, 'PL/', 1180, [0.90, 0.88, 0.93]),
  brightside: sup('Brightside Print Ltd', '26 Dyeworks, Tarnwick TW3 5BP', 'brightsideprint', 'GB 900 0019 19', 30, 'BP-', 3307, [0.99, 0.90, 0.82]),
  standform: sup('Standform Exhibitions Ltd', '6 Hangar Way, Eastmere EM7 7SE', 'standform', 'GB 900 0020 20', 30, 'SE', 1450, [0.85, 0.92, 0.90]),
  whitlock: sup('Whitlock Audit LLP', '11 Exchange Row, Eastmere EM1 4WA', 'whitlockaudit', 'GB 900 0021 21', 30, 'WA-', 860, [0.88, 0.90, 0.93]),
};
type S = keyof typeof SUPPLIERS;
/** Gave a price, and has never been paid for anything. */
const ORBIT = sup('Orbit Displays', '2 Viaduct Arches, Eastmere EM6 4AD', 'orbitdisplays', 'GB 900 0022 22', 30, 'OD', 1, [0.90, 0.86, 0.94]);
/** Neither was there when the books moved in, so they aren't in the old system's files. */
const STUDIO = sup('Fensterlicht Studios GmbH', 'Speicherstrasse 0, Hamburg, Germany', 'fensterlicht', 'DE 000 000 022', 14, 'FL-', 2207, [0.88, 0.90, 0.96]);
const TAMARACK = { name: 'Tamarack Point Hotels Inc', address: '40 Birch Landing\nSaranac Falls, New York\nUnited States', bank: 'TAMARACK POINT HOTELS' };
const CUSTOMERS = {
  harbour: { name: 'Harbour Hotels Ltd', address: '1 Harbour Parade\nEastmere EM3 4HH', terms: 30, lag: 3, bank: 'HARBOUR HOTELS' },
  council: { name: 'Eastmere Council', address: 'Civic Centre\nEastmere EM1 1EC', terms: 30, lag: 18, bank: 'EASTMERE COUNCIL BACS' },
  linden: { name: 'Linden & Rowe Solicitors LLP', address: '12 Chancery Row\nEastmere EM1 9LR', terms: 14, lag: -1, bank: 'LINDEN AND ROWE' },
  fernhill: { name: 'Fernhill Dental Group Ltd', address: '88 Fernhill Avenue\nTarnwick TW6 8FD', terms: 30, lag: 5, bank: 'FERNHILL DENTAL' },
  quayside: { name: 'Quayside Coffee Roasters Ltd', address: '3 Quayside\nEastmere EM3 1QC', terms: 30, lag: 12, bank: 'QUAYSIDE COFFEE' },
  marlowe: { name: 'Marlowe House Care Ltd', address: 'Marlowe House\nTarnwick TW7 1MH', terms: 30, lag: 0, bank: 'MARLOWE HOUSE CARE' },
  tarn: { name: 'Tarn Valley Housing Association', address: '5 Weir Street\nTarnwick TW2 9TV', terms: 30, lag: 6, bank: 'TARN VALLEY HA' },
  foundry: { name: 'Old Foundry Studios Ltd', address: '1 Foundry Yard\nTarnwick TW4 2BD', terms: 30, lag: 5, bank: 'OLD FOUNDRY STUDIOS' },
};
type C = keyof typeof CUSTOMERS;

export async function calder(db: Db, today: Day, people: People): Promise<void> {
  // Copied, because each run counts up its own invoice numbers.
  const book: Record<S, Sup> = structuredClone(SUPPLIERS);
  // The year always starts eight months before this one, so the demonstration has the same shape whenever it is loaded.
  const S0 = addMonths(startOfMonth(today), -8), cut = addDays(S0, -1);
  await db.q("select set_config('newbooks.now', $1, true)", [`${S0} 08:00:00+00`]);
  const org = await createOrganisation(db, {
    name: 'Calder & Finch Ltd', sector: 'business', yearStartMonth: +S0.slice(5, 7), vatNumber: 'GB 900 0100 10', companyNumber: '99012345',
    address: 'Unit 4, Foundry Yard\nTarnwick TW4 2BD', email: 'accounts@calderfinch.example', settings: { demo: true, hourlyCost: 2400 },
  }, S0);
  const s = new Story(db, org, S0, today, people), sys = systemCtx(db, org, S0);
  // The company calls these accounts after what it does. Everybody else starts with plainer names.
  for (const [code, name] of [['4000', 'Project income'], ['4010', 'Design fees'], ['4020', 'Maintenance contracts'], ['5020', 'Tool and plant hire']]) await db.q('update accounts set name = $3 where org_id = $1 and code = $2', [org.id, code, name]);
  const gen = (await departments(sys))[0].id;
  await saveDepartment(sys, { code: 'FIN', name: 'Finance and admin' }, gen);
  const dept: Record<string, string> = { FIN: gen };
  for (const [code, name] of [['DES', 'Design studio'], ['PRJ', 'Projects'], ['OPS', 'Operations']]) dept[code] = await saveDepartment(sys, { code, name });

  const at = (n: string) => `${n}@calderfinch.example`;
  await s.join('priya', 'Priya Nair', at('priya'), 'finance_assistant');
  await s.join('tom', 'Tom Ashworth', at('tom'), 'management_accountant');
  await s.join('grace', 'Grace Okafor', at('grace'), 'finance_manager', { limit: 100_000 * P });
  await s.join('daniel', 'Daniel Reeve', at('daniel'), 'finance_director', { limit: 500_000 * P });
  await s.join('helen', 'Helen Calder', at('helen'), 'ceo', { limit: 1_000_000 * P });
  await s.join('marcus', 'Marcus Lee', at('marcus'), 'budget_holder', { departmentId: dept.DES, limit: 5_000 * P });
  await s.join('ben', 'Ben Carter', at('ben'), 'budget_holder', { departmentId: dept.OPS, limit: 5_000 * P });
  await s.join('imran', 'Imran Sadiq', at('imran'), 'budget_holder', { departmentId: dept.PRJ, limit: 10_000 * P });
  await s.join('aisha', 'Aisha Rahman', at('aisha'), 'staff', { departmentId: dept.DES });
  await s.join('leah', 'Leah Marsh', at('leah'), 'staff', { departmentId: dept.PRJ });
  await s.join('sam', 'Sam Whitlock', 'sam@whitlockaudit.example', 'auditor');
  await s.join('rowan', 'Rowan Pike', 'rowan@pikerowan.example', 'practice_accountant');
  await saveDepartment(sys, { code: 'FIN', name: 'Finance and admin', managerId: s.as('daniel').userId }, gen);

  const acc = Object.fromEntries((await s.q('select code, id from accounts where org_id = $1', [org.id])).map((a) => [a.code, a.id])) as Record<string, string>;
  const banks = await s.q('select b.id, a.code from bank_accounts b join accounts a on a.id = b.account_id where b.org_id = $1', [org.id]);
  const current = banks.find((b) => b.code === '1200').id as string, reserve = banks.find((b) => b.code === '1210').id as string;
  await saveBank(sys, current, { name: 'Current account', sortCode: '00-00-14', accountNumber: '00027731', pays: { file: 'natwest', asOne: false, serviceUser: '' } });
  await saveBank(sys, reserve, { name: 'Reserve account', sortCode: '00-00-14', accountNumber: '00027749' });
  const roles: Record<string, string> = { finance_manager: 'grace', finance_director: 'daniel', ceo: 'helen' };
  const supplier = {} as Record<S, string>, customer = {} as Record<C, string>;
  // Nothing else happens until the opening balances are in, whichever day of the week the year starts on.
  const ready = plus(s.month(0, 1), 2), day = (i: number, d: number) => { const x = s.month(i, d); return i === 0 && d > 1 && x < ready ? ready : x; };

  // Budgets: a flat month for most costs, a season for energy ------------------------------------
  const flat = (v: number) => Array<number>(12).fill(v * P);
  const BUDGET: [string, string, number[]][] = [
    ['5000', 'PRJ', flat(24_000)], ['5010', 'PRJ', flat(22_000)], ['5020', 'PRJ', flat(2_000)], ['6000', 'PRJ', flat(24_600)], ['6010', 'PRJ', flat(2_850)], ['6020', 'PRJ', flat(740)], ['6050', 'PRJ', flat(500)], ['7200', 'PRJ', flat(450)],
    ['6000', 'DES', flat(13_900)], ['6010', 'DES', flat(1_610)], ['6020', 'DES', flat(420)], ['6040', 'DES', flat(250)], ['7100', 'DES', flat(600)], ['7110', 'DES', flat(960)], ['7400', 'DES', flat(850)],
    ['6000', 'OPS', flat(4_250)], ['6010', 'OPS', flat(495)], ['6020', 'OPS', flat(130)], ['7000', 'OPS', flat(6_250)], ['7010', 'OPS', flat(1_480)], ['7030', 'OPS', flat(950)], ['7040', 'OPS', flat(680)], ['7120', 'OPS', flat(320)], ['7320', 'OPS', [2_460, 0, 0, 2_460, 0, 0, 2_460, 0, 0, 2_460, 0, 0].map((v) => v * P)], ['7600', 'OPS', flat(260)], ['8000', 'OPS', flat(1_095)], ['8000', 'DES', flat(620)],
    ['7020', 'OPS', Array.from({ length: 12 }, (_, i) => season(addMonths(S0, i)))],
    ['6000', 'FIN', flat(9_900)], ['6010', 'FIN', flat(1_150)], ['6020', 'FIN', flat(300)], ['6030', 'FIN', flat(350)], ['7210', 'FIN', flat(150)], ['7300', 'FIN', flat(350)], ['7310', 'FIN', flat(1_075)], ['7500', 'FIN', flat(230)],
    ['4000', 'PRJ', flat(122_000)], ['4010', 'DES', flat(14_500)], ['4020', 'OPS', flat(4_350)],
  ];
  const FY = +S0.slice(0, 4) + (S0.slice(5, 7) === '01' ? 0 : 1);
  s.on(day(0, 1), '09:30', async () => { for (const [a, d, m] of BUDGET) await setBudget(s.as('tom'), FY, acc[a], dept[d], m); await submitBudget(s.as('tom'), FY); });
  s.on(day(0, 1), '16:20', () => decideBudget(s.as('daniel'), FY, true));

  // Moving in -------------------------------------------------------------------------------------
  const kestrelEnd = addDays(today, 80), cleanEnd = addDays(today, 95), insureEnd = addDays(today, 128);
  const OPEN_AP: [S, string, number, number, string][] = [['ashdown', 'AT-5521', 24, 9_870, 'invoice'], ['copperline', 'CE-0981', 19, 11_640, 'invoice'], ['finlay', 'FJ-310', 16, 6_480, 'invoice'], ['volt', 'VV-88213', 9, 1_326, 'invoice'], ['castleton', 'CF22030', 12, 8_316, 'invoice'], ['ashdown', 'AT-5498C', 20, 240, 'credit']];
  const OPEN_AR: [C, string, number, number][] = [['harbour', 'S-1182', 20, 49_440], ['council', 'S-1174', 38, 28_800], ['linden', 'S-1185', 11, 12_960], ['tarn', 'S-1169', 25, 17_520], ['foundry', 'S-1187', 14, 5_040]];
  const ASSETS: [string, string, number, number, number, string, string][] = [
    ['Workshop fit-out', '10', 48_000, 120, 36, 'Workshop', 'OPS'], ['Design workstations (8)', '20', 16_800, 48, 20, 'Design studio', 'DES'], ['Server and network', '20', 9_600, 48, 20, 'Comms cupboard', 'OPS'],
    ['Studio desks and chairs', '30', 18_000, 84, 28, 'Design studio', 'DES'], ['CNC router', '40', 36_000, 96, 24, 'Workshop', 'OPS'], ['Panel saw', '40', 11_400, 96, 40, 'Workshop', 'OPS'],
  ];
  const written = (cost: number, life: number, months: number) => sum(spread(cost * P, life).slice(0, months), (x) => x);
  const cost = (code: string) => sum(ASSETS.filter((a) => a[1] === code), (a) => a[2] * P), dep = (code: string) => sum(ASSETS.filter((a) => a[1] === code), (a) => written(a[2], a[3], a[4]));
  const TB: [string, string, string, number][] = [
    ['10', 'Leasehold improvements', '0010', cost('10')], ['11', 'Leasehold improvements depreciation', '0011', -dep('10')], ['20', 'Computers', '0020', cost('20')], ['21', 'Computers depreciation', '0021', -dep('20')],
    ['30', 'Furniture', '0030', cost('30')], ['31', 'Furniture depreciation', '0031', -dep('30')], ['40', 'Workshop machinery', '0040', cost('40')], ['41', 'Workshop machinery depreciation', '0041', -dep('40')],
    ['1100', 'Debtors control account', '1100', sum(OPEN_AR, (a) => a[3] * P)], ['1200', 'Bank current account', '1200', 86_420_15], ['1210', 'Savings account', '1210', 60_000_00],
    ['2100', 'Creditors control account', '2100', -sum(OPEN_AP, (a) => (a[4] === 'credit' ? -a[3] : a[3]) * P)], ['2109', 'Goods received not invoiced', '2110', -1_700_00], ['2115', 'Accruals', '2120', -6_500_00], ['2202', 'VAT liability', '2202', -24_310_42],
    ['2210', 'PAYE liability', '2210', -14_860_00], ['2220', 'Pensions payable', '2220', -3_790_00], ['2240', 'Corporation tax', '2240', -45_990_00], ['2300', 'Bank loan', '2300', -40_000_00], ['3000', 'Ordinary shares', '3000', -100_00],
    ['4000', 'Sales: contracts', '4000', -1_362_400_00], ['4001', 'Sales: design', '4010', -214_800_00], ['4002', 'Sales: maintenance', '4020', -47_300_00], ['4904', 'Interest receivable', '4910', -1_420_00],
    ['5000', 'Materials purchased', '5000', 276_300_00], ['5100', 'Sub-contractors', '5010', 262_500_00], ['5200', 'Plant hire', '5020', 22_800_00], ['7003', 'Staff salaries', '6000', 602_000_00], ['7006', 'Employers NI', '6010', 69_200_00], ['7007', 'Employers pensions', '6020', 18_100_00],
    ['7100', 'Rent', '7000', 72_000_00], ['7103', 'General rates', '7010', 17_100_00], ['7200', 'Electricity', '7020', 13_260_00], ['7800', 'Repairs and renewals', '7030', 8_950_00], ['7801', 'Cleaning', '7040', 7_920_00], ['7802', 'Small equipment', '7100', 4_300_00],
    ['7505', 'Software and subscriptions', '7110', 11_040_00], ['7550', 'Telephone and fax', '7120', 3_720_00], ['7400', 'Travelling', '7200', 5_310_00], ['7403', 'Entertainment', '7210', 2_480_00], ['7600', 'Legal fees', '7300', 3_900_00], ['7601', 'Audit and accountancy fees', '7310', 12_500_00],
    ['8204', 'Insurance', '7320', 9_480_00], ['6201', 'Advertising', '7400', 9_700_00], ['7901', 'Bank charges', '7500', 2_640_00], ['7504', 'Office stationery', '7600', 2_950_00], ['8001', 'Depreciation', '8000', 19_896_00], ['9001', 'Taxation', '9000', 45_990_00],
  ];
  TB.push(['3200', 'Profit and loss account', '3100', -sum(TB, (t) => t[3])]);
  const old = (n: number) => addDays(cut, -n);
  const contracts: [string, S, Day, Day, number, number, string, number | '', number | '', string, string][] = [
    ['Unit 4 lease', 'meridian', addMonths(S0, -30), addDays(addMonths(S0, 30), -1), 180, 75_000, 'no', '', '', 'OPS', 'ben'],
    ['Design software, 40 licences', 'kestrel', addDays(addMonths(kestrelEnd, -12), 1), kestrelEnd, 60, 11_520, 'yes', 40, 26, 'DES', 'marcus'],
    ['Office and workshop cleaning', 'brightway', addDays(addMonths(cleanEnd, -24), 1), cleanEnd, 60, 8_160, 'yes', '', '', 'OPS', 'ben'],
    ['Telephone and broadband', 'swift', addMonths(S0, -14), addDays(addMonths(S0, 22), -1), 30, 3_840, 'yes', '', '', 'OPS', 'ben'],
    ['Accountancy services', 'pike', addMonths(S0, -12), addDays(addMonths(S0, 24), -1), 90, 6_000, 'yes', '', '', 'FIN', 'grace'],
    ['Business insurance', 'fairholm', addDays(addMonths(insureEnd, -24), 1), insureEnd, 30, 9_840, 'yes', '', '', 'OPS', 'daniel'],
    ['Lift maintenance', 'stonebridge', addMonths(S0, -6), addDays(addMonths(S0, 18), -1), 60, 1_800, 'yes', '', '', 'OPS', 'ben'],
  ];
  const files = (complete: boolean): [FileKind, string, string][] => [
    ['trial_balance', 'Trial balance.csv', csv(['Nominal code', 'Account name', 'Debit', 'Credit'], TB.map(([c, n, , v]) => [c, n, v > 0 ? pounds(v) : '', v < 0 ? pounds(-v) : '']))],
    ['suppliers', 'Suppliers.csv', csv(['Name', 'Email', 'Address', 'VAT number', 'Terms days', 'Sort code', 'Account number'], Object.values(SUPPLIERS).map((x, i) => [x.name, x.mail, x.address, x.vat, x.terms, `00-00-${20 + i}`, `000${41200 + i * 37}`]))],
    ['customers', 'Customers.csv', csv(['Name', 'Email', 'Address', 'Terms days'], Object.entries(CUSTOMERS).map(([k, x]) => [x.name, `payments@${k}.example`, x.address, x.terms]))],
    ['open_ap', 'Unpaid supplier invoices.csv', csv(['Supplier', 'Reference', 'Date', 'Due date', 'Amount', 'Type'], OPEN_AP.filter((_, i) => complete || i !== 4).map(([k, r, n, v, t]) => [SUPPLIERS[k].name, r, showDate(old(n)), showDate(addDays(old(n), SUPPLIERS[k].terms)), v.toFixed(2), t]))],
    ['open_ar', 'Unpaid customer invoices.csv', csv(['Customer', 'Reference', 'Date', 'Due date', 'Amount', 'Type'], OPEN_AR.map(([k, r, n, v]) => [CUSTOMERS[k].name, r, showDate(old(n)), showDate(addDays(old(n), CUSTOMERS[k].terms)), v.toFixed(2), 'invoice']))],
    ['open_orders', 'Open orders.csv', csv(['Order', 'Date', 'Supplier', 'Department', 'Description', 'Ordered', 'Received', 'Invoiced', 'Unit price', 'Account', 'VAT rate'], [['P-2231', showDate(old(12)), SUPPLIERS.ashdown.name, 'Projects', '18mm birch plywood sheet', 60, 40, 0, '42.50', '5000', '20%']])],
    ['uncleared', 'Uncleared items.csv', csv(['Account', 'Date', 'Reference', 'Amount'], [['1200', showDate(old(6)), 'Cheque 104417', '-486.00']])],
    ['assets', 'Fixed assets.csv', csv(['Name', 'Account', 'Acquired', 'Cost', 'Depreciation', 'Life months', 'Location'], ASSETS.map(([n, a, c, life, m, where]) => [n, a, showDate(addMonths(S0, -m)), c.toFixed(2), pounds(written(c, life, m)), life, where]))],
    ['contracts', 'Contracts.csv', csv(['Title', 'Supplier', 'Start', 'End', 'Notice days', 'Annual value', 'Auto renews', 'Licences bought', 'Licences used'], contracts.map(([t, k, a, b, n, v, r, x, y]) => [t, SUPPLIERS[k].name, showDate(a), showDate(b), n, v.toFixed(2), r, x, y]))],
    ['history', 'Past transactions.csv', csv(['Date', 'Reference', 'Account', 'Party', 'Description', 'Amount'], history(S0))],
  ];
  let move = '';
  s.on(day(0, 1), '10:05', async () => {
    move = await createProject(s.as('tom'), { name: 'Move from LedgerPro', source: 'LedgerPro', cutover: cut });
    for (const [k, name, text] of files(false)) await addFile(s.as('tom'), move, k, name, text);
    await saveMapping(s.as('tom'), move, Object.fromEntries(TB.map(([c, , to]) => [c, to])));
  });
  s.on(day(0, 1), '11:20', () => rehearse(s.as('tom'), move));
  s.on(day(0, 1), '14:10', async () => { const f = files(true).find((x) => x[0] === 'open_ap')!; await addFile(s.as('tom'), move, f[0], f[1], f[2]); await rehearse(s.as('tom'), move); });
  s.on(plus(day(0, 1), 1), '09:15', async () => {
    const r = await rehearse(s.as('grace'), move);
    if (!r.passed) throw new Error(JSON.stringify(r.checks.filter((c) => c.state === 'fail')));
    await commitMigration(s.as('grace'), move);
    await s.q("update migrations_in set last_report = jsonb_set(last_report, '{at}', to_jsonb($2::text)) where id = $1", [move, `${s.day}T09:15:00.000Z`]);
    for (const [k, v] of Object.entries(SUPPLIERS)) supplier[k as S] = (await s.q('select id from suppliers where org_id = $1 and name = $2', [org.id, v.name]))[0].id;
    for (const [k, v] of Object.entries(CUSTOMERS)) customer[k as C] = (await s.q('select id from customers where org_id = $1 and name = $2', [org.id, v.name]))[0].id;
    // The old system held no departments or owners, so they are filled in here as they would be on screen.
    for (const c of contracts) await s.q('update contracts set department_id = $3, owner_id = $4, usage_checked_on = case when licences_used is null then null else $5::date end where org_id = $1 and title = $2', [org.id, c[0], dept[c[9]], s.as(c[10]).userId, s.day]);
    for (const a of ASSETS) await s.q('update assets set department_id = $3 where org_id = $1 and name = $2', [org.id, a[0], dept[a[6]]]);
    await s.join('jo', 'Jo Lindqvist', 'jo@northlight.example', 'supplier', { supplierId: supplier.northlight });
  });
  s.on(plus(day(0, 1), 1), '14:30', async () => { let n = 0; for (const id of Object.values(supplier)) await verifyBank(s.as('grace'), id, `Called 01632 960${String(110 + n++)}, the number on their last statement`); });
  s.on(plus(day(0, 1), 2), '10:40', () => attachEvidence(s.as('tom'), move, OPEN_AP.slice(0, 3).map(([k, ref, n, v]) => ({ name: `${ref}.pdf`, bytes: bill(k, { ref, date: old(n), lines: [['As delivered', 1, (v * P) / 1.2, 20]] }) }))));

  // Suppliers' bills, as they arrive by email -------------------------------------------------------
  const bill = (k: S, o: Bill) => supplierBill(book[k], { name: org.name, lines: ['Unit 4, Foundry Yard', 'Tarnwick TW4 2BD'] }, o);
  const latest = new Map<S, string>();
  async function arrive(k: S, lines: L[], po?: string): Promise<string> {
    const r = nextRef(book[k]), res = await receive(s.system, { from: `${SUPPLIERS[k].name} <${SUPPLIERS[k].mail}>`, to: org.email!, subject: `Invoice ${r}`, body: `Please find invoice ${r} attached.\n\n${SUPPLIERS[k].name}`, attachments: [{ name: `${r}.pdf`, bytes: bill(k, { ref: r, date: s.day, po, lines }) }] });
    if (!res.invoices[0]) throw new Error(`${r} was not entered: ${res.outcome}`);
    latest.set(k, r);
    return res.invoices[0];
  }
  /** A bill with no order. Agreed contract charges post themselves; the rest go to whoever holds the budget. */
  const direct = (when: Day, k: S, d: string, lines: L[], leave = false) => s.on(when, '08:20', async () => {
    const id = await arrive(k, lines);
    const [i] = await s.q('select status, department_id from ap_invoices where id = $1', [id]);
    if (i.status !== 'approval') return;
    if (i.department_id !== dept[d]) {
      const ls = await s.q('select id, account_id from ap_invoice_lines where invoice_id = $1', [id]);
      await recodeInvoice(s.as('priya'), id, ls.map((l) => ({ id: l.id, accountId: l.account_id, departmentId: dept[d] })));
    }
    if (!leave) s.on(plus(s.day, 1), '11:45', () => sign(id));
  });
  async function sign(id: string): Promise<void> {
    const [t] = await s.q("select assignee_id from tasks where entity_id = $1 and kind = 'approve_invoice' and status = 'open'", [id]);
    if (!t) return;
    await decideInvoice(t.assignee_id ? s.byUser(t.assignee_id) : s.as('grace'), id, true);
    s.on(plus(s.day, 1), '10:15', () => sign(id));
  }
  const kwh = [1_110, 1_035, 905, 880, 910, 1_040, 1_320, 1_985, 2_040];
  for (let i = 0; i <= 8; i++) {
    const m = showMonth(addMonths(S0, i));
    direct(day(i, 4), 'meridian', 'OPS', [[`Rent for ${m}, Unit 4`, 1, 6_250 * P]]);
    direct(day(i, 5), 'kestrel', 'DES', [[`Design software licences, ${m}`, 40, 24 * P]]);
    // Last month's phone bill never came, and nobody has noticed yet.
    if (i !== 7) direct(day(i, 8), 'swift', 'OPS', [[`Broadband and phones, ${m}`, 1, 320 * P]]);
    direct(day(i, 11), 'pike', 'FIN', [[`Accountancy services, ${m}`, 1, 500 * P]]);
    // Two of the electricity bills turn up after the month has ended, so those months need an accrual.
    const late = i === 3 || i === 6;
    direct(late ? day(i + 1, 3) : day(i, 12), 'volt', 'OPS', [[`Electricity, ${m}`, kwh[i] * 4, 27]]);
    // The cleaning price goes up part way through the year, so it stops matching the agreed charge and asks for a person.
    direct(day(i, 24), 'brightway', 'OPS', [[`Office and workshop cleaning, ${m}`, 1, (i < 5 ? 680 : 745) * P]]);
    direct(day(i, 17), 'inkwell', 'OPS', [['Paper, toner and kitchen supplies', 1, [212, 188, 241, 176, 265, 233, 254, 298, 219][i] * P]]);
    if (i % 3 === 0) { direct(day(i, 6), 'fairholm', 'OPS', [[`Business insurance premium, quarter from ${m}`, 1, 2_460 * P, 0]]); direct(day(i, 9), 'stonebridge', 'OPS', [['Lift maintenance, quarterly visit', 1, 450 * P]]); }
  }
  direct(day(1, 16), 'stonebridge', 'OPS', [['Boiler repair, workshop', 1, 640 * P]]);
  direct(day(1, 19), 'whitlock', 'FIN', [[`Audit of the year ended ${showDate(cut)}`, 1, 6_900 * P]]);
  direct(day(1, 18), 'brightside', 'DES', [['Marketing brochures, 2,000 copies', 2_000, 58]]);
  direct(day(2, 13), 'larder', 'FIN', [['Client dinner, Harbour Hotels', 1, 310 * P]]);
  direct(day(2, 19), 'penrose', 'FIN', [['Legal advice on subcontract terms', 1, 950 * P]]);
  direct(day(3, 15), 'stonebridge', 'OPS', [['Gutter repairs and roof inspection', 1, 380 * P]]);
  direct(day(4, 10), 'hollis', 'FIN', [['Recruitment fee, senior designer', 1, 4_200 * P]]);
  direct(day(4, 20), 'brightside', 'DES', [['Marketing exhibition graphics', 1, 3_400 * P]]);
  direct(day(5, 9), 'larder', 'FIN', [['Client lunch, Tarn Valley', 1, 280 * P]]);
  direct(day(5, 14), 'stonebridge', 'OPS', [['Lift door repair', 1, 1_250 * P]]);
  direct(day(5, 21), 'penrose', 'FIN', [['Legal advice on lease', 1, 1_400 * P]]);
  direct(day(6, 23), 'hollis', 'PRJ', [['Agency staff, site carpenter, 2 weeks', 80, 37 * P]]);
  direct(day(7, 10), 'stonebridge', 'OPS', [['Emergency roof repair after storm damage', 1, 8_400 * P]]);
  direct(day(7, 14), 'larder', 'FIN', [['Client dinner, Harbour Hotels opening', 1, 420 * P]]);
  direct(day(7, 25), 'hollis', 'PRJ', [['Agency staff, two site carpenters, 4 weeks', 184, 37 * P]]);
  direct(s.back(4), 'brightside', 'DES', [['Marketing case study photography', 1, 760 * P]], true);

  // Requests, orders, deliveries and the bills that follow ------------------------------------------------
  type Item = [string, number, number, string];
  /** Items of stock, by what they are called. */
  const spare: Record<string, string> = {};
  interface Order { by: string; to?: string; dept: string; from: S; title: string; why?: string; items: Item[]; parts?: number[][]; wait?: number; priced?: number; after?: (invoice: string) => void }
  const buy = (when: Day, o: Order) => s.on(when, '09:20', async () => {
    const r = await createRequisition(s.as(o.by), { title: o.title, justification: o.why, neededBy: plus(when, (o.wait ?? 4) + 3), departmentId: dept[o.dept], supplierId: supplier[o.from], receiverId: s.as(o.to ?? o.by).userId, lines: o.items.map(([description, qty, unitPrice, a]) => ({ description, qty, unitPrice, taxCode: 'S', accountId: acc[a], itemId: a === '1000' ? spare[description] : null })) });
    if (r.short) await goWithout(s.as(o.by), r.id, 'Their prices are fixed for the year by our agreement with them');
    s.on(s.day, '14:10', () => approve(r.id, o));
  });
  async function approve(id: string, o: Order): Promise<void> {
    const [w] = await s.q("select approver_id, approver_role from approvals where entity_id = $1 and status = 'waiting' order by step limit 1", [id]);
    if (!w) return;
    const d = await decideRequisition(w.approver_id ? s.byUser(w.approver_id) : s.as(roles[w.approver_role]), id, true);
    if (!d.poId) { s.on(plus(s.day, 1), '10:05', () => approve(id, o)); return; }
    const parts = o.parts ?? [o.items.map((x) => x[1])];
    parts.forEach((qty, n) => s.on(plus(s.day, (o.wait ?? 4) - 1 + n * 3), '11:30', async () => {
      const ls = await s.q('select id from po_lines where po_id = $1 order by line_no', [d.poId]);
      await recordReceipt(s.as(o.to ?? o.by), d.poId!, ls.map((l, k) => ({ poLineId: l.id, qty: qty[k] ?? 0 })));
      if (n === parts.length - 1) s.on(plus(s.day, 1), '08:45', async () => { const inv = await arrive(o.from, o.items.map(([t, q, u], k): L => [t, q, k === 0 && o.priced ? o.priced : u]), d.poNumber); o.after?.(inv); });
    }));
  }
  const ply = [42_50, 42_50, 42_50, 46_00, 46_00, 46_00, 49_80, 49_80, 49_80], sheets = [120, 140, 150, 130, 140, 160, 150, 260, 150], oak = [80, 78, 90, 84, 85, 70, 88, 160, 60];
  const floor = [290, 270, 300, 265, 280, 300, 260, 420, 210], wiring = [11_800, 10_400, 12_600, 9_900, 12_200, 11_100, 12_900, 21_600, 10_800], joiner = [9_600, 11_300, 10_100, 10_800, 9_400, 11_700, 10_600, 20_400, 9_700], hire = [1_840, 1_620, 2_110, 1_480, 2_050, 1_930, 2_240, 3_360, 1_710];
  for (let i = 0; i <= 8; i++) {
    const timber: Item[] = [['18mm birch plywood sheet', sheets[i], ply[i], '5000'], ['Oak board, 2.4m', oak[i], 61_20, '5000']];
    buy(day(i, i === 0 ? 5 : 3), { by: 'leah', dept: 'PRJ', from: 'ashdown', title: `Timber for ${showMonth(addMonths(S0, i))}`, items: timber, parts: i % 3 === 2 && i < 8 ? [[Math.floor(sheets[i] / 2), oak[i]], [Math.ceil(sheets[i] / 2), 0]] : undefined, priced: i === 8 ? 52_40 : undefined });
    buy(day(i, 9), { by: 'leah', dept: 'PRJ', from: 'castleton', title: 'Engineered oak flooring', items: [['Engineered oak flooring, square metre', floor[i], 38_50, '5000']], wait: 5 });
    buy(day(i, 6), { by: 'leah', dept: 'PRJ', from: 'copperline', title: i === 7 ? 'Electrical installation, Harbour Hotels stage brought forward' : 'Electrical installation', items: [[i === 7 ? 'Electrical installation, two stages' : 'Electrical installation, first and second fix', 1, wiring[i] * P, '5010']], wait: 9 });
    buy(day(i, 7), { by: 'leah', dept: 'PRJ', from: 'finlay', title: i === 7 ? 'Bespoke joinery, Harbour Hotels stage brought forward' : 'Bespoke joinery', items: [['Bespoke joinery and fitting', 1, joiner[i] * P, '5010']], wait: 10 });
    buy(day(i, 10), { by: 'leah', dept: 'PRJ', from: 'sternhaul', title: 'Access platform and tool hire', items: [['Access platform hire, day', hire[i] / 10, 10 * P, '5020']], wait: 4 });
  }
  buy(day(2, 6), { by: 'aisha', dept: 'DES', from: 'northlight', title: 'Docking stations for the studio', items: [['USB-C docking station', 8, 142_50, '7100']] });
  buy(day(4, 5), { by: 'aisha', dept: 'DES', from: 'northlight', title: 'Large-format plotter', why: 'The old plotter can no longer be repaired.', items: [['Large-format plotter, A1', 1, 4_850 * P, '0020']], after: (id) => s.on(plus(s.day, 2), '15:20', () => addAsset(s.as('tom'), { name: 'Large-format plotter', serial: 'NDP-A1-2207', location: 'Design studio', departmentId: dept.DES, costAccountId: acc['0020'], acquired: s.day, cost: 4_850 * P, lifeMonths: 60, invoiceId: id })) });
  buy(day(6, 6), { by: 'aisha', dept: 'DES', from: 'northlight', title: 'Drawing tablets', items: [['Pen display tablet', 3, 318 * P, '7100']] });
  buy(day(7, 5), { by: 'leah', to: 'leah', dept: 'PRJ', from: 'sternhaul', title: 'Edge bander', why: 'Cuts the cost of finishing panels that are now sent out.', items: [['Edge banding machine', 1, 6_400 * P, '0040']], wait: 6 });
  // The rest of an order that was part delivered when the company moved.
  s.on(day(0, 7), '10:50', async () => {
    const [po] = await s.q("select id from purchase_orders where org_id = $1 and number = 'P-2231'", [org.id]), [l] = await s.q('select id from po_lines where po_id = $1', [po.id]);
    await s.q('update purchase_orders set receiver_id = $2 where id = $1', [po.id, s.as('leah').userId]);
    await recordReceipt(s.as('leah'), po.id, [{ poLineId: l.id, qty: 20 }]);
    s.on(plus(s.day, 1), '08:40', () => arrive('ashdown', [['18mm birch plywood sheet', 60, 42_50]], 'P-2231').then(() => undefined));
  });

  // Ten monitors. Eight arrive, ten are invoiced, and the supplier starts to chase.
  s.on(s.back(17), '09:35', async () => {
    const r = await createRequisition(s.as('aisha'), { title: 'Monitors for the design studio', justification: 'The new designers are working on laptop screens.', neededBy: s.back(8), departmentId: dept.DES, supplierId: supplier.northlight, receiverId: s.as('aisha').userId, lines: [{ description: '27 inch monitor', qty: 10, unitPrice: 185_00, taxCode: 'S', accountId: acc['7100'] }] });
    s.on(s.back(16), '10:20', async () => {
      const d = await decideRequisition(s.as('marcus'), r.id, true, 'Needed for the two new starters');
      s.on(s.back(8), '14:25', async () => { const [l] = await s.q('select id from po_lines where po_id = $1', [d.poId]); await recordReceipt(s.as('aisha'), d.poId!, [{ poLineId: l.id, qty: 8 }], s.day, 'Two boxes missing from the delivery'); });
      s.on(s.back(7), '08:50', () => arrive('northlight', [['27 inch monitor', 10, 185_00]], d.poNumber).then(() => undefined));
      s.on(s.back(1), '15:40', () => receive(s.system, { from: 'Jo Lindqvist <accounts@northlight.example>', to: org.email!, subject: `Invoice ${latest.get('northlight')}: when will this be paid?`, body: `Hello,\n\nCan you tell me when invoice ${latest.get('northlight')} will be paid? Our records show it as approved for delivery last week.\n\nThanks,\nJo Lindqvist\nNorthlight Displays`, attachments: [] }));
    });
  });
  // Two more requests: one for the budget holder, and one that goes over budget and has reached finance.
  s.on(s.back(2), '11:10', () => createRequisition(s.as('aisha'), { title: 'Colour calibration kits', justification: 'Client samples are not matching the screen.', neededBy: plus(today, 10), departmentId: dept.DES, supplierId: supplier.northlight, lines: [{ description: 'Screen calibration kit', qty: 4, unitPrice: 169_00, taxCode: 'S', accountId: acc['7100'] }] }));
  // The finance director had just asked for three quotes on anything large, so the second one arrives with prices to compare.
  s.on(s.back(5), '11:30', async () => { await saveSettings(s.as('daniel'), { quotes: { count: 3, above: 5_000 * P } }); await s.reload(); });
  const us = { name: org.name, lines: ['Unit 4, Foundry Yard', 'Tarnwick TW4 2BD'] }, writes = (k: S, number: string, body: string, attachments: { name: string; bytes: Buffer }[] = []) => receive(s.system, { from: `${SUPPLIERS[k].name} <${SUPPLIERS[k].mail}>`, to: org.email!, subject: `Re: Request for a quote, ${number}`, body: `${body}\n\n${SUPPLIERS[k].name}`, attachments });
  s.on(s.back(5), '13:15', async () => {
    const r = await createRequisition(s.as('aisha'), { title: 'Stand for the spring interiors show', justification: 'Last year\'s show brought in two hotel clients.', neededBy: plus(today, 25), departmentId: dept.DES, supplierId: supplier.standform, lines: [{ description: 'Exhibition stand, 6m by 3m', qty: 1, unitPrice: 6_800 * P, taxCode: 'S', accountId: acc['7400'] }] });
    await askForQuotes(s.as('aisha'), r.id, [supplier.brightside], plus(s.day, 3), 'It has to go up in one evening and come down in one morning.');
    s.on(s.back(5), '16:05', () => addQuote(s.as('aisha'), r.id, { company: '', net: null, note: 'Taking it down is extra. They wouldn\'t say how much.', file: { name: 'Orbit Displays quote.pdf', bytes: supplierQuote(ORBIT, us, { ref: 'OD-0418', date: s.day, about: r.number, lines: [['Exhibition stand, 6m by 3m, delivered and put up', 1, 6_350 * P]], notes: ['Taking down after the show is charged at cost.'] }) } }));
    s.on(s.back(4), '09:10', () => writes('brightside', r.number, 'Our quote is attached. It includes putting the stand up and taking it down.', [{ name: 'BQ-771.pdf', bytes: supplierQuote(SUPPLIERS.brightside, us, { ref: 'BQ-771', date: s.day, about: r.number, lines: [['Exhibition stand, 6m by 3m, up and down', 1, 7_150 * P]] }) }]));
    s.on(s.back(4), '09:50', () => decideRequisition(s.as('marcus'), r.id, true, 'Orbit leaves out taking it down, so Standform is the safer price. Worth doing if finance can find the money').then(() => undefined));
  });
  // And one that has two prices out of three, so it hasn't reached anyone for a decision yet.
  s.on(s.back(3), '10:25', async () => {
    const r = await createRequisition(s.as('leah'), { title: 'Oak panelling for the town hall entrance', justification: 'The council chose oak over the painted panels.', neededBy: plus(today, 15), departmentId: dept.PRJ, supplierId: supplier.ashdown, receiverId: s.as('leah').userId, lines: [{ description: 'Oak wall panel, 2.4m by 0.6m', qty: 24, unitPrice: 232_50, taxCode: 'S', accountId: acc['5000'] }] });
    await askForQuotes(s.as('leah'), r.id, [supplier.finlay, supplier.castleton], plus(today, 3));
    s.on(s.back(1), '11:35', () => writes('finlay', r.number, `We can make these for £5,940 plus VAT, delivered to your workshop by ${showDate(plus(today, 12))}.`));
  });

  // Sales ------------------------------------------------------------------------------------------
  const line: StatementLine[] = [], saved: StatementLine[] = [];
  const pay = (d: Day, description: string, amount: number) => { line.push({ date: d, description, amount }); };
  const SALES: [C, 'P' | 'D' | 'M', string, number, number][][] = [
    [['harbour', 'P', 'Quayside refit, stage 1', 46_000, 6], ['council', 'P', 'Library interiors, stage 1', 27_500, 9], ['harbour', 'D', 'Restaurant concept design', 9_800, 13], ['linden', 'P', 'Meeting rooms', 31_200, 17], ['tarn', 'P', 'Show home fit-out, Weir Street', 19_800, 22], ['foundry', 'D', 'Studio layout design', 7_200, 25]],
    [['harbour', 'P', 'Quayside refit, stage 2', 38_500, 5], ['council', 'P', 'Library interiors, stage 2', 31_000, 11], ['fernhill', 'P', 'Reception fit-out, Fernhill Avenue', 22_400, 15], ['tarn', 'P', 'Community room fit-out', 24_600, 19], ['foundry', 'D', 'Reception design', 8_400, 23], ['linden', 'D', 'Library design', 6_900, 26]],
    [['harbour', 'P', 'Quayside refit, stage 3', 52_000, 4], ['council', 'P', 'Library interiors, final stage', 24_300, 10], ['linden', 'P', 'Client suite', 28_700, 16], ['quayside', 'D', 'Roastery shop design', 6_200, 18], ['tarn', 'P', 'Show home fit-out, Mill Bank', 18_200, 22], ['foundry', 'D', 'Wayfinding design', 7_900, 26]],
    [['harbour', 'P', 'Quayside refit, stage 4', 41_500, 6], ['council', 'P', 'Customer centre, stage 1', 33_600, 12], ['harbour', 'D', 'Spa concept design', 10_400, 14], ['fernhill', 'P', 'Two treatment rooms', 26_800, 19], ['tarn', 'P', 'Office refurbishment, stage 1', 21_000, 24]],
    [['harbour', 'P', 'Spa fit-out, stage 1', 44_200, 5], ['linden', 'P', 'Ground floor refurbishment', 36_400, 10], ['council', 'P', 'Customer centre, stage 2', 22_900, 15], ['tarn', 'P', 'Office refurbishment, stage 2', 26_300, 20], ['foundry', 'D', 'Gallery design', 9_100, 25]],
    [['harbour', 'P', 'Spa fit-out, stage 2', 39_800, 4], ['council', 'P', 'Customer centre, final stage', 35_200, 11], ['fernhill', 'P', 'Waiting area cabinets', 14_500, 12], ['quayside', 'D', 'Second shop design', 6_200, 10], ['tarn', 'P', 'Sheltered housing lounge', 28_400, 21], ['linden', 'D', 'Archive room design', 7_800, 26]],
    [['harbour', 'P', 'Spa fit-out, stage 3', 47_600, 6], ['council', 'P', 'Museum shop, stage 1', 29_900, 10], ['linden', 'P', 'First floor refurbishment', 33_500, 16], ['foundry', 'D', 'Event space design', 8_600, 20], ['tarn', 'P', 'Show home fit-out, Lock View', 17_900, 25]],
    [['harbour', 'P', 'Penthouse suites, two stages brought forward', 68_400, 9], ['council', 'P', 'Museum shop, final stage', 26_700, 12], ['tarn', 'P', 'Kitchen replacement, phase 1', 23_500, 18], ['linden', 'P', 'Partner offices', 21_800, 20], ['foundry', 'D', 'Café design', 9_400, 23], ['harbour', 'D', 'Rooftop bar concept design', 8_200, 26]],
    [['council', 'P', 'Town hall entrance, stage 1', 28_800, 4], ['harbour', 'P', 'Rooftop bar, stage 1', 36_000, 9], ['linden', 'P', 'Partner offices, final stage', 14_900, 14], ['tarn', 'P', 'Kitchen replacement, phase 2', 22_700, 18], ['foundry', 'D', 'Workshop design', 7_600, 23]],
  ];
  const INCOME = { P: ['4000', 'PRJ'], D: ['4010', 'DES'], M: ['4020', 'OPS'] };
  const sell = (when: Day, k: C, kind: 'P' | 'D' | 'M', what: string, net: number, unpaid?: (id: string) => void) => s.on(when, '15:30', async () => {
    const x = CUSTOMERS[k], due = addDays(s.day, x.terms);
    const r = await createSale(s.as('priya'), { customerId: customer[k], date: s.day, lines: [{ description: what, qty: 1, unitPrice: net * P, taxCode: 'S', accountId: acc[INCOME[kind][0]], departmentId: dept[INCOME[kind][1]] }] });
    if (unpaid) return unpaid(r.id);
    // Most customers quote the invoice. The council never does, so its receipts are recognised by name and amount.
    const on = plus(addDays(due, x.lag - 1), 1);
    pay(on, k === 'council' ? x.bank : `${x.bank} ${r.number}`, net * P + bp(net * P, 2000));
  });
  SALES.forEach((ms, i) => {
    for (const [k, kind, what, net, d] of ms) sell(day(i, d), k, kind, what, net,
      k === 'fernhill' && i === 5 ? (id) => s.on(plus(addDays(s.day, 24), 1), '11:15', () => setSaleDispute(s.as('priya'), id, true, 'Two cabinet doors were fitted out of line. The customer will pay once they are rehung'))
        : k === 'quayside' && i === 5 ? () => undefined : undefined);
    sell(day(i, 2), 'marlowe', 'M', `Maintenance contract, ${showMonth(addMonths(S0, i))}`, 1_950);
    sell(day(i, 3), 'tarn', 'M', `Planned maintenance, ${showMonth(addMonths(S0, i))}`, 2_400);
  });

  // Spares for the maintenance contracts, kept in stock for the last three months ---------------------------------
  const LED = 'LED panel, 600 x 600', CLOSER = 'Overhead door closer', TILE = 'Carpet tiles, slate, box of 20';
  const SPARES: [string, string, string, S, number, number, number, number][] = [['LED-600', LED, 'each', 'copperline', 38_00, 62_00, 10, 24], ['DCL-04', CLOSER, 'each', 'finlay', 27_50, 49_00, 4, 12], ['CPT-SL', TILE, 'box', 'castleton', 64_00, 98_00, 3, 10]];
  s.on(day(5, 1), '10:40', async () => { for (const [code, name, unit, from, buyPrice, sellPrice, reorderAt, reorderQty] of SPARES) spare[name] = await saveItem(s.as('priya'), { code, name, unit, supplierId: supplier[from], buyPrice, sellPrice, reorderAt, reorderQty, incomeAccountId: acc['4020'], departmentId: dept.OPS }); });
  const why = 'Spares for the maintenance contracts, so that a repair doesn\'t wait for a delivery';
  buy(day(5, 6), { by: 'ben', dept: 'OPS', from: 'copperline', title: 'LED panels for stock', why, items: [[LED, 24, 38_00, '1000']] });
  buy(day(5, 6), { by: 'ben', dept: 'OPS', from: 'finlay', title: 'Door closers for stock', why, items: [[CLOSER, 12, 27_50, '1000']] });
  buy(day(5, 7), { by: 'ben', dept: 'OPS', from: 'castleton', title: 'Carpet tiles for stock', why, items: [[TILE, 10, 64_00, '1000']] });
  // The second lot of panels cost more, so what is held is worth the average of the two.
  buy(day(7, 4), { by: 'ben', dept: 'OPS', from: 'copperline', title: 'More LED panels for stock', why, items: [[LED, 12, 41_00, '1000']] });
  const spares = (when: Day, k: C, parts: [string, number][]) => s.on(when, '15:50', async () => {
    const x = CUSTOMERS[k], items = await Promise.all(parts.map(([name]) => itemOf(s.as('priya'), spare[name])));
    const r = await createSale(s.as('priya'), { customerId: customer[k], date: s.day, lines: parts.map(([name, qty], n) => ({ description: name, qty, unitPrice: items[n].sell_price!, taxCode: 'S', accountId: acc['4020'], departmentId: dept.OPS, itemId: spare[name] })) });
    const net = sum(parts.map(([, qty], n) => qty * items[n].sell_price!), (x) => x);
    pay(plus(addDays(addDays(s.day, x.terms), x.lag - 1), 1), `${x.bank} ${r.number}`, net + bp(net, 2000));
  });
  spares(day(5, 27), 'marlowe', [[LED, 6], [CLOSER, 2]]);
  spares(day(6, 13), 'quayside', [[LED, 4], [TILE, 2]]);
  spares(day(6, 27), 'marlowe', [[LED, 5], [CLOSER, 3]]);
  spares(day(7, 16), 'tarn', [[LED, 3], [TILE, 3]]);
  // Counted late last month. One panel had been dropped, and somebody other than whoever counted accepted it.
  s.on(day(7, 22), '16:20', async () => {
    const id = await startCount(s.as('priya'), { note: 'Before the month ends' }), { lines } = await countOf(s.as('priya'), id);
    await enterCount(s.as('priya'), id, lines.map((l) => ({ itemId: l.item_id, counted: l.expected - (l.item_id === spare[LED] ? 1 : 0) })));
    await handOver(s.as('priya'), id);
    s.on(plus(s.day, 1), '10:35', () => postCount(s.as('grace'), id));
  });
  // Yesterday's sale took the panels below the level to ask for more at. Nobody has asked yet.
  spares(s.back(1), 'marlowe', [[LED, 8]]);

  // A client in the United States, and the studio in Hamburg that makes the pictures for them, since the sixth month ----------
  const inDollars: StatementLine[] = [], held = { bank: '', studio: '', client: '' };
  s.on(day(5, 2), '10:20', async () => {
    await saveCurrencies(s.as('grace'), ['EUR', 'USD']); await s.reload(); await tendRates(s.system);
    held.bank = await saveBank(s.as('grace'), null, { name: 'Dollar account', sortCode: '', accountNumber: '', currency: 'USD' });
    held.studio = await saveSupplier(s.as('priya'), { name: STUDIO.name, email: STUDIO.mail, address: STUDIO.address, vatNumber: STUDIO.vat, termsDays: STUDIO.terms, currency: 'EUR', abroad: 'services', iban: 'DE89 3704 0044 0532 0130 00', bic: 'COBADEFFXXX', defaultAccountId: acc['5010'] });
    held.client = await saveCustomer(s.as('priya'), { name: TAMARACK.name, email: 'payables@tamarackpoint.example', address: TAMARACK.address, termsDays: 30, chase: true, currency: 'USD', abroad: 'services' });
    s.on(plus(s.day, 1), '14:30', () => verifyBank(s.as('grace'), held.studio, 'Called the number on their contract and read the last four digits back'));
  });
  const pictures = structuredClone(STUDIO);
  [1_840, 2_260, 1_975, 2_120].forEach((euros, n) => s.on(day(5 + n, 16), '08:30', async () => {
    const ref = nextRef(pictures), res = await receive(s.system, { from: `${STUDIO.name} <${STUDIO.mail}>`, to: org.email!, subject: `Invoice ${ref}`, body: `Dear customer, invoice ${ref} is attached.`, attachments: [{ name: `${ref}.pdf`, bytes: supplierBill(STUDIO, { name: org.name, lines: ['Unit 4, Foundry Yard', 'Tarnwick TW4 2BD'] }, { ref, date: s.day, currency: 'EUR', lines: [[`Pictures of the Tamarack lobby, set ${n + 1}`, 1, euros * P, 0]] }) }] });
    if (!res.invoices[0]) throw new Error(`${ref} was not entered: ${res.outcome}`);
    const [i] = await s.q('select id, status, department_id from ap_invoices where id = $1', [res.invoices[0]]);
    if (i.status !== 'approval') return;
    if (i.department_id !== dept.PRJ) { const ls = await s.q('select id, account_id from ap_invoice_lines where invoice_id = $1', [i.id]); await recodeInvoice(s.as('priya'), i.id, ls.map((l) => ({ id: l.id, accountId: l.account_id, departmentId: dept.PRJ }))); }
    s.on(plus(s.day, 1), '11:50', () => sign(i.id));
  }));
  // Euros have a run of their own. The bank adds its margin, so what it takes is a little more than the rate says.
  for (const i of [6, 7, 8]) { const when = day(i, 3); if (when < s.back(2)) s.on(plus(when, -1), '10:45', async () => {
    let r: { id: string };
    try { r = await proposeRun(s.as('priya'), when, current, addDays(when, 13), 'EUR'); } catch (e) { if (e instanceof UserError) return; throw e; }
    s.on(s.day, '15:50', () => approveRun(s.as('grace'), r.id));
    s.on(when, '09:25', async () => { await releaseRun(s.as('priya'), r.id); for (const p of await s.q('select number, amount from payments where run_id = $1', [r.id])) pay(plus(s.day, 1), `FENSTERLICHT STUDIO ${p.number}`, -bp(p.amount, 10_140)); });
  }); }
  // Two stages have been paid in dollars. The third came to the current account, where the bank had already turned it into pounds.
  ([[5, 'concept design', 9_600], [6, 'detailed design', 12_400], [7, 'drawings for the builders', 14_250], [8, 'site visits', 6_800]] as const).forEach(([i, what, net]) => s.on(day(i, 12), '15:40', async () => {
    const r = await createSale(s.as('priya'), { customerId: held.client, date: s.day, currency: 'USD', lines: [{ description: `Lobby at Tamarack Point, ${what}`, qty: 1, unitPrice: net * P, taxCode: 'F', accountId: acc['4010'], departmentId: dept.DES }] }), on = plus(addDays(s.day, 32), 1);
    if (i < 7) inDollars.push({ date: on, description: `${TAMARACK.bank} ${r.number}`, amount: net * P }, { date: on, description: 'INCOMING WIRE FEE', amount: -15_00 });
    else if (i === 7) { const [{ gross }] = await s.q('select gross from ar_invoices where id = $1', [r.id]); pay(plus(addDays(s.day, 30), 1), TAMARACK.bank, bp(gross, 9_905)); }
  }));
  const across = day(7, 21); inDollars.push({ date: across, description: 'TRANSFER TO CURRENT ACCOUNT', amount: -8_000_00 }); s.on(across, '12:00', async () => { const r = await rateFor(s.system, 'USD', s.day); pay(s.day, 'FROM DOLLAR ACCOUNT', bp(toPounds(8_000_00, r!.rate), 9_930)); });
  for (const [k, r, n, v] of OPEN_AR) pay(plus(addDays(old(n), CUSTOMERS[k].terms + CUSTOMERS[k].lag), 0 + 1), `${CUSTOMERS[k].bank} ${r}`, v * P);

  // Payroll runs here while HMRC's rates are known for every month. Otherwise it is a journal, drafted by one person and approved by another ----------------------
  const own = ratesKnown(S0);
  if (own) staff(s, { acc, dept, bank: current, line: pay });
  const GROSS: Record<string, number> = { PRJ: 24_600, DES: 13_900, OPS: 4_250, FIN: 9_900 };
  pay(day(0, 22), 'HMRC PAYE', -14_860_00); pay(day(0, 19), 'WORKPLACE PENSION', -3_790_00);
  for (let i = 0; i <= 8; i++) {
    const gross = Object.fromEntries(Object.entries(GROSS).map(([d, g]) => [d, (d === 'DES' && i >= 5 ? g + 2_900 : d === 'PRJ' && i === 7 ? g + 1_860 : g) * P]));
    const total = sum(Object.values(gross), (g) => g), mine = bp(total, 500), taxed = bp(total, 1_800), net = total - mine - taxed;
    const ni = Object.fromEntries(Object.entries(gross).map(([d, g]) => [d, bp(g, 1_160)])), pen = Object.fromEntries(Object.entries(gross).map(([d, g]) => [d, bp(g, 300)]));
    const er = sum(Object.values(ni), (g) => g), pn = sum(Object.values(pen), (g) => g);
    if (!own) s.on(day(i, 24), '10:30', async () => {
      const j = await submitJournal(s.as('tom'), { date: s.day, description: `Payroll for ${showMonth(s.day)}`, lines: [
        ...Object.entries(gross).map(([d, v]) => ({ accountId: acc['6000'], departmentId: dept[d], debit: v })), ...Object.entries(ni).map(([d, v]) => ({ accountId: acc['6010'], departmentId: dept[d], debit: v })), ...Object.entries(pen).map(([d, v]) => ({ accountId: acc['6020'], departmentId: dept[d], debit: v })),
        { accountId: acc['2230'], credit: net }, { accountId: acc['2210'], credit: taxed + er }, { accountId: acc['2220'], credit: mine + pn }] });
      s.on(plus(s.day, 1), '09:40', () => decideJournal(s.as('grace'), j.id, true));
    });
    if (!own) { pay(day(i, 27), 'SALARIES BACS', -net); pay(day(i + 1, 22), 'HMRC PAYE', -(taxed + er)); pay(day(i + 1, 19), 'WORKPLACE PENSION', -(mine + pn)); }
    // Direct debits, card spending and interest. The first of each is coded by a person and the rest follow the rule.
    pay(day(i, 5), 'TARNWICK DISTRICT COUNCIL RATES', -1_480_00); pay(day(i, 15), 'LOAN 55120 REPAYMENT', -1_000_00); pay(day(i, 15), 'LOAN 55120 INTEREST', -(187_50 - i * 4_69)); pay(day(i, 28), 'MONTHLY ACCOUNT CHARGE', -38_50);
    pay(day(i, 13), 'RAIL TICKETS CARD 4471', -[214_60, 186_20, 341_80, 228_40, 297_10, 263_90, 402_30, 517_70, 244_40][i]); pay(day(i, 20), 'FUEL CARD 0093', -[142_18, 156_40, 161_75, 138_92, 170_06, 149_33, 163_87, 211_54, 158_21][i]);
    saved.push({ date: day(i, 28), description: 'INTEREST', amount: 142_10 + i * 3_15 });
  }
  const CODE: [RegExp, string, string | null, string][] = [
    [/^HMRC PAYE/, '2210', null, 'HMRC PAYE'], [/^WORKPLACE PENSION/, '2220', null, 'WORKPLACE PENSION'], [/^SALARIES/, '2230', null, 'SALARIES BACS'], [/^HMRC VAT/, '2202', null, 'HMRC VAT'], [/^TARNWICK DISTRICT/, '7010', 'OPS', 'TARNWICK DISTRICT COUNCIL RATES'],
    [/REPAYMENT$/, '2300', null, 'LOAN 55120 REPAYMENT'], [/^LOAN/, '7500', 'FIN', 'LOAN 55120 INTEREST'], [/CHARGE$/, '7500', 'FIN', 'MONTHLY ACCOUNT CHARGE'], [/^RAIL/, '7200', 'PRJ', 'RAIL TICKETS'], [/^FUEL/, '7200', 'PRJ', 'FUEL CARD'], [/^INTEREST$/, '4910', null, 'INTEREST'], [/^TRANSFER TO RESERVE/, '1210', null, ''], [/^TRANSFER TO CURRENT/, '1200', null, ''], [/^INCOMING WIRE FEE/, '7500', 'FIN', 'INCOMING WIRE FEE'],
  ];
  const old1 = plus(day(0, 3), 1);
  pay(old1, 'CHEQUE 104417', -486_00);
  pay(day(4, 18), 'TRANSFER TO RESERVE', -40_000_00); saved.push({ date: day(4, 18), description: 'TRANSFER FROM CURRENT', amount: 40_000_00 });
  pay(day(1, 10), 'HMRC VAT DIRECT DEBIT', -24_310_42);

  // Until the bank is connected, Priya loads a statement file. After that the same lines happen at the practice bank and NewBooks reads them itself.
  let fed = false;
  const import_ = async () => {
    const upTo = addDays(s.day, -1), came: string[] = [];
    for (const [bank, from, there] of [[current, line, '00001400027731'], [reserve, saved, '00001400027749'], [held.bank, inDollars, null]] as const) {
      const now = from.filter((l) => l.date <= upTo).sort((a, b) => a.date.localeCompare(b.date));
      for (const l of now) from.splice(from.indexOf(l), 1);
      if (!now.length) continue;
      came.push(bank);
      if (fed && there) await meanwhile<PracticeBank>(s.system, 'bank_feed', (b) => happen(b, there, now.map((l) => ({ date: l.date, text: l.description, amount: l.amount }))));
      else await importStatement(s.as('priya'), bank, now);
    }
    if (fed && came.length) await fetchFeeds(s.system);
    for (const bank of came) {
      for (const t of await s.q('select id, description from bank_transactions where org_id = $1 and bank_account_id = $2 and journal_id is null and suggestion is null order by date', [org.id, bank])) {
        const c = CODE.find(([re]) => re.test(t.description));
        const [still] = await s.q('select 1 from bank_transactions where id = $1 and journal_id is null', [t.id]);
        if (!c || !still) continue;
        const [rule] = c[3] ? await s.q('select 1 from bank_rules where org_id = $1 and contains = $2', [org.id, c[3]]) : [1];
        await codeLine(s.as('priya'), t.id, { accountId: acc[c[1]], departmentId: c[2] ? dept[c[2]] : null, remember: rule ? undefined : c[3] });
      }
    }
  };
  // Grace connected the bank about eleven weeks ago, so its 90 days are nearly up and she is about to be asked whether it may carry on.
  s.on(plus(addDays(today, -79), 1), '09:30', async () => {
    await import_();
    const link = await agree(s.as('grace'), await connectBank(s.as('grace')));
    await afterAgreeing(s.as('grace'), link.id);
    // The bank also shares a savings account that the company doesn't keep in its books.
    for (const f of (await bankLink(s.as('grace'), link.id)).feeds.filter((x) => !x.bank_account_id)) await placeFeed(s.as('grace'), f.id, 'none');
    fed = true;
  });

  // Payment runs twice a month. One person prepares, another approves ------------------------------------------
  const run = (when: Day) => {
    s.on(plus(when, -1), '10:20', async () => {
      let r: { id: string; total: number };
      try { r = await proposeRun(s.as('priya'), when, current, addDays(when, 13)); } catch (e) { if (e instanceof UserError) return; throw e; }
      s.on(s.day, '15:45', () => approveRun(s.as(r.total > 100_000 * P ? 'daniel' : 'grace'), r.id));
      s.on(when, '09:10', async () => {
        await releaseRun(s.as('priya'), r.id);
        for (const p of await s.q('select p.number, p.amount, s.name from payments p join suppliers s on s.id = p.supplier_id where p.run_id = $1 order by p.number', [r.id])) pay(plus(s.day, 1), `${p.name.replace(/\b(Ltd|LLP|Co)\b/g, '').replace(/[^A-Za-z ]/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase().slice(0, 18)} ${p.number}`, -p.amount);
      });
    });
  };
  for (let i = 0; i <= 8; i++) for (const d of [14, 28]) { const when = day(i, d); if (when < s.back(2)) run(when); }

  // Every Friday the statement is loaded, and every working morning NewBooks does its round -----------------------
  for (let d = plus(old1, 1); d < today; d = plus(d, 1)) {
    const recent = daysBetween(d, today) <= 45, w = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (w === 5) s.on(d, '16:40', import_);
    if (recent || w === 1 || w === 4) s.on(d, '07:05', () => sweep(s.system));
  }
  s.on(s.back(1), '09:05', import_);

  // Month end. It takes a little less time each month. The last one is left for whoever is looking -----------------
  const journal = async (date: Day, description: string, from: string, to: string, amount: number) => {
    const j = await submitJournal(s.as('tom'), { date, description, lines: [{ accountId: acc[from], debit: amount * P, departmentId: from < '3' ? null : dept.FIN }, { accountId: acc[to], credit: amount * P, departmentId: to < '3' ? null : dept.FIN }] });
    s.on(s.day, '12:20', () => decideJournal(s.as('grace'), j.id, true));
  };
  // The next audit is paid for a month at a time, so that it doesn't all land when the bill comes.
  const audit = (i: number) => journal(addDays(addMonths(S0, i + 1), -1), `Audit fee, one month's share for ${showMonth(addMonths(S0, i))}`, '7310', '2120', 575);
  s.on(day(1, 23), '10:30', () => journal(s.day, "Release last year's audit accrual, now the bill has arrived", '2120', '7310', 6_500));
  s.on(s.back(4), '10:15', () => audit(7));
  [12, 11, 10, 9, 8, 8, 7].forEach((d, i) => {
    const when = day(i + 1, d), id = async () => (await periodFor(s.system, addMonths(S0, i))).id;
    s.on(when, '09:00', import_);
    s.on(when, '09:40', async () => {
      const p = await periodFor(s.as('tom'), addMonths(S0, i));
      await runDepreciation(s.as('tom'), p.id);
      for (const a of await suggestAccruals(s.as('tom'), p)) await postAccrual(s.as('tom'), p.id, a.key);
      // The insurance is billed a quarter at a time and shared over its three months. Nobody did it for October's bill, so NewBooks still asks.
      if (i < 6) for (const x of await suggestAdvance(s.as('tom'), p)) await shareOut(s.as('tom'), x.key, x.from, x.to);
      await postAdvance(s.as('tom'), p.id);
      if ((await revaluationDue(s.as('tom'), p.end_date)).due.length) await revalue(s.as('tom'), p.id);
      await audit(i);
    });
    s.on(when, '16:10', async () => closePeriod(s.as('grace'), await id()));
  });
  s.on(day(1, 6), '15:20', async () => { await agree(s.as('grace'), await connectVat(s.as('grace'))); await askHmrc(s.as('grace'), desk(s.as('grace'))); });
  for (const i of [3, 6]) s.on(day(i, 20), '11:00', async () => {
    const v = await nextVatPeriod(s.as('tom')), id = await finaliseVat(s.as('tom'), v.start, v.end);
    s.on(s.day, '15:40', () => fileVat(s.as('grace'), id, { headers: desk(s.as('grace')), confirmed: true }));
    const [r] = await s.q('select boxes from vat_returns where org_id = $1 order by end_date desc limit 1', [org.id]);
    pay(day(i + 1, 10), 'HMRC VAT DIRECT DEBIT', -r.boxes.box5);
  });

  // Everything else that would be going on -----------------------------------------------------------------------
  s.on(day(3, 8), '10:10', async () => { const id = await requestTransfer(s.as('marcus'), { amount: 600 * P, reason: 'Two designers need the new drawing software course', fromAccount: acc['7400'], fromDepartment: dept.DES, toAccount: acc['6040'], toDepartment: dept.DES }); s.on(plus(s.day, 1), '12:00', () => decideTransfer(s.as('grace'), id, true)); });
  s.on(s.back(2), '16:05', () => requestTransfer(s.as('marcus'), { amount: 1_200 * P, reason: 'We are paying for 14 design licences nobody uses, and we need screens more', fromAccount: acc['7110'], fromDepartment: dept.DES, toAccount: acc['7100'], toDepartment: dept.DES }));
  s.on(day(5, 16), '14:00', async () => { for (const a of await s.q("select id, name from assets where org_id = $1 and location = 'Workshop'", [org.id])) if (a.name !== 'Panel saw') await verifyAsset(s.as('tom'), a.id, 'Workshop'); });
  s.on(day(6, 12), '10:00', async () => {
    const [i] = await s.q("select i.supplier_ref from ap_invoices i where i.org_id = $1 and i.supplier_id = $2 and i.status = 'paid' and not i.opening order by i.invoice_date limit 1", [org.id, supplier.copperline]);
    const id = await createRequest(s.as('sam'), { title: 'Support for a subcontractor invoice', detail: 'Please show the order, proof of delivery and payment.', reference: i.supplier_ref });
    s.on(plus(s.day, 1), '09:30', async () => { const [r] = await s.q('select response from audit_requests where id = $1', [id]); await answerRequest(s.as('grace'), id, r.response); });
    s.on(plus(s.day, 2), '11:00', () => closeRequest(s.as('sam'), id, true));
  });
  s.on(s.back(3), '10:30', async () => { const [i] = await s.q("select i.supplier_ref from ap_invoices i join ap_invoice_lines l on l.invoice_id = i.id where i.org_id = $1 and l.description like 'Emergency roof%'", [org.id]); await createRequest(s.as('sam'), { title: 'Evidence for the roof repair', detail: 'It is the largest building cost this year and there is no purchase order.', reference: i?.supplier_ref }); });
  s.on(s.back(3), '14:20', async () => {
    const [i] = await s.q("select supplier_ref from ap_invoices where org_id = $1 and supplier_id = $2 and status = 'paid' order by invoice_date desc limit 1", [org.id, supplier.copperline]);
    const r = await receive(s.system, { from: SUPPLIERS.copperline.mail, to: org.email!, subject: `Has ${i.supplier_ref} been paid?`, body: `Hi, could you confirm whether invoice ${i.supplier_ref} has been paid?\n\nCopperline Electrical`, attachments: [] });
    if (r.replyId) { const [m] = await s.q('select body from messages where id = $1', [r.replyId]); s.on(s.day, '14:32', () => sendDraft(s.as('priya'), r.replyId!, m.body)); }
  });
  // Two questions the directors asked at the last meeting.
  s.on(s.back(6), '11:20', async () => {
    await saveScenario(s.as('tom'), { name: 'Council work stops in February', base: 'budget', changes: [{ accountId: acc['4000'], kind: 'amount', value: -28_000 * P, from: 11 }, { accountId: acc['5010'], kind: 'percent', value: -1_500, from: 11 }, { accountId: acc['5000'], kind: 'percent', value: -1_500, from: 11 }] });
    await saveScenario(s.as('tom'), { name: 'Two carpenters on the payroll', base: 'budget', changes: [{ accountId: acc['6000'], kind: 'amount', value: 5_600 * P, from: 10 }, { accountId: acc['6010'], kind: 'amount', value: 640 * P, from: 10 }, { accountId: acc['6020'], kind: 'amount', value: 170 * P, from: 10 }, { accountId: acc['5010'], kind: 'percent', value: -2_500, from: 10 }] });
  });
  // New bank details are held until a second person has called the supplier.
  s.on(s.back(5), '15:10', async () => { const x = SUPPLIERS.sternhaul; await saveSupplier(s.as('priya'), { name: x.name, email: x.mail, address: x.address, vatNumber: x.vat, termsDays: x.terms, sortCode: '00-00-61', accountNumber: '00093310' }, supplier.sternhaul); });
  // A supplier nobody has met, a customer with something to say, and money that doesn't say what it is for.
  s.on(s.back(2), '08:35', () => receive(s.system, { from: 'studio@meadowsigns.example', to: org.email!, subject: 'Invoice 0148', body: 'Invoice for the hoarding panels attached. Thanks, Meadow Signs', attachments: [{ name: 'Meadow Signs 0148.pdf', bytes: paper({
    title: 'Invoice', from: { name: 'Meadow Signs', lines: ['Barn 2, Upper Meadow, Tarnwick TW8 3MS'] }, to: { name: org.name, lines: ['Unit 4, Foundry Yard'] }, tint: [0.86, 0.93, 0.80], meta: [['Invoice number', '0148'], ['Invoice date', showDate(s.back(3))]],
    columns: [{ label: 'Description', w: 245 }, { label: 'Quantity', w: 55, right: true }, { label: 'Unit price', w: 75, right: true }, { label: 'VAT', w: 50, right: true }, { label: 'Net', w: 74, right: true }], rows: [['Printed hoarding panel, 2.4m', '6', money(84_00), '0%', money(504_00)]], totals: [['Net total', money(504_00)], ['VAT', money(0)], ['Total due', money(504_00)]] }) }] }));
  s.on(s.back(2), '12:25', () => receive(s.system, { from: 'payments@fernhill.example', to: org.email!, subject: 'Cabinet doors in the waiting area', body: 'Hello,\n\nYour fitter came on Tuesday and one of the two doors is still catching. We will release payment as soon as it is right.\n\nFernhill Dental Group', attachments: [] }));
  s.on(plus(s.back(4), 0), '08:00', async () => { pay(s.day, 'TARN VALLEY HA ON ACCOUNT', 10_000_00); });
  s.on(s.back(3), '09:20', async () => {
    await import_();
    const [t] = await s.q("select id from bank_transactions where org_id = $1 and description = 'TARN VALLEY HA ON ACCOUNT' and journal_id is null", [org.id]);
    if (t) await receiveLine(s.as('priya'), t.id, customer.tarn);
    const [i] = await s.q("select gross - paid as due from ar_invoices where org_id = $1 and customer_id = $2 and status = 'issued' and kind = 'invoice' order by due_date limit 1", [org.id, customer.foundry]);
    if (i) pay(plus(s.day, 1), 'FASTER PAYMENT 88213 OFS TRADING', i.due);
  });
  pay(day(7, 27), 'CARD 4471 TOOL COUNTER', -64_80);
  s.on(s.back(1), '10:45', () => proposeRun(s.as('priya'), plus(today, 1), current, addDays(today, 7)).then(() => undefined, (e) => { if (!(e instanceof UserError)) throw e; }));
  s.on(s.back(1), '11:30', () => submitJournal(s.as('tom'), { date: addDays(startOfMonth(today), -1), description: 'Charge half of the storm roof repair to Projects, whose store it covers', lines: [{ accountId: acc['7030'], departmentId: dept.PRJ, debit: 4_200 * P }, { accountId: acc['7030'], departmentId: dept.OPS, credit: 4_200 * P }] }).then(() => undefined));

  // The year the old software finished ------------------------------------------------------------
  // Its trial balance came over with the move, so NewBooks can make that year's accounts and tax return. Tom has prepared them, the tax is
  // in the books, and they wait for the directors.
  const formed = addMonths(S0, -84);
  s.on(s.back(9), '10:10', async () => {
    const tom = s.as('tom');
    await saveCompany(tom, { limited_by: 'shares', activity: 'Designing and fitting shop and exhibition interiors', formed_on: formed, office: '', utr: '99 01234 567' });
    for (const name of ['Helen Calder', 'Daniel Reeve']) await saveOfficer(tom, { name, role: 'director', starts_on: formed, ends_on: null });
    const id = await beginAccounts(tom, cut), kinds = ['10', '20', '30', '40'];
    // What each kind of equipment had cost and lost a year before the move, from the same register, and the rest of that year's accounts.
    const then = (k: string) => Math.round(sum(ASSETS.filter((a) => a[1] === k), (a) => written(a[2], a[3], a[4] - 12)) / P), fixed = sum(kinds, (k) => cost(k) / P - then(k));
    const owed = { trade_creditors: 31_950, tax_due: 62_300, accruals: 6_400, loans_later: 50_000 }, debtors = 72_400, kept = Math.round(-TB.at(-1)![3] / P);
    await saveBefore(tom, id, { amounts: { turnover: 1_486_300, materials: 548_900, overheads: 824_600, interest_in: 1_180, tax: 26_240, tangible: fixed, trade_debtors: debtors, cash: 100 + kept + sum(Object.values(owed), (v) => v) - fixed - debtors, ...owed, share_capital: 100, retained: kept },
      dividends: 80_000, people: 19, checked: true }, Object.fromEntries(kinds.map((k) => [`00${k}`, { cost: cost(k) / P, used: then(k), sold_cost: 0, sold_used: 0 }])));
    const m = await made(tom, id), { small: _, ...told } = m.told;
    await saveQuestions(tom, id, { ordinary: true, leases: 'none', soon: 0, tax_earlier: 0, told: { ...told, people: m.people ?? 20 },
      small: { ...m.row.answers.small, shares: [{ kind: 'Ordinary shares of £1 each', number: 100, nominal: 100 }], short_leases: { cost: 72_000, within: 75_000, between: 112_500, after: 0 } } });
    await saveTaxQuestions(tom, m.returns[0].id, { associated: 0, others: 0, holding: false, instalments: null, use_loss: true, pools: { main: 41_200, special: 0 }, losses: { early: 0, later: 0 }, lent: [], owing: 0, paid: 0, note: '',
      bank: { bank: 'Tarnwick & District Bank', sort: '00-00-14', account: '00027731', name: 'Calder & Finch Ltd' } });
  });
  s.on(s.back(8), '14:05', async () => {
    const [y] = await s.q('select id from yearly_accounts where org_id = $1', [org.id]), m = await made(s.as('grace'), y.id);
    // The old accountants' estimate of the tax was in the trial balance. The return's figure replaces it.
    if (!m.tax.ready) return;
    if (Math.abs(m.tax.owed - m.tax.posted) >= 100) await postTax(s.as('grace'), y.id);
    // A small company also shows the tax it will pay later on equipment it has already claimed for.
    const now = await made(s.as('grace'), y.id);
    if (now.row.framework === 'small' && now.tax.deferred !== null && Math.abs(now.tax.deferred - (now.figures.amounts.deferred_tax ?? 0)) > 1) await postDeferred(s.as('grace'), y.id);
  });

  await s.play();
}

/** Winter costs roughly twice what summer does. */
function season(d: Day): number { return [1_900, 1_850, 1_600, 1_250, 1_100, 950, 900, 920, 1_050, 1_300, 1_650, 1_850][+d.slice(5, 7) - 1] * P; }

/** A year of the old system's detail. The repairs add up to the balance in the old trial balance. */
function history(start: Day): (string | number)[][] {
  const d = (m: number, n: number) => showDate(addDays(addMonths(start, -m), n - 1));
  const repairs: [number, number, string, string, number][] = [
    [12, 9, 'SB-0602', 'Boiler service', 385], [11, 14, 'SB-0611', 'Gutter repairs', 460], [10, 6, 'SB-0629', 'Lift repair', 1_180], [9, 21, 'SB-0640', 'Damp treatment, ground floor', 1_475], [8, 11, 'SB-0655', 'Lighting replacement', 890], [7, 4, 'SB-0668', 'Fire door closer', 210],
    [5, 17, 'SB-0689', 'Roof inspection', 340], [4, 12, 'SB-0697', 'Workshop floor repair', 1_960], [3, 8, 'SB-0708', 'Drain clearance', 275], [2, 19, 'SB-0719', 'Five-year electrical test', 1_775]];
  const rows: (string | number)[][] = repairs.map(([m, n, r, what, v]) => [d(m, n), r, '7800 Repairs and renewals', SUPPLIERS.stonebridge.name, what, v.toFixed(2)]);
  for (let m = 12; m >= 1; m--) {
    rows.push([d(m, 4), `MP/${5_800 + (12 - m) * 9}`, '7100 Rent', SUPPLIERS.meridian.name, 'Monthly rent, Unit 4', '6000.00'], [d(m, 5), `KC${38_900 + (12 - m) * 71}`, '7505 Software and subscriptions', SUPPLIERS.kestrel.name, 'Design software licences', '920.00'], [d(m, 24), `BW${7_420 + (12 - m) * 17}`, '7801 Cleaning', SUPPLIERS.brightway.name, 'Office and workshop cleaning', '660.00']);
    rows.push([d(m, 8), `AT-${5_260 + (12 - m) * 14}`, '5000 Materials purchased', SUPPLIERS.ashdown.name, '18mm birch plywood sheet and oak board', (9_800 + ((m * 37) % 11) * 310).toFixed(2)], [d(m, 16), `CE-${820 + (12 - m) * 8}`, '5100 Sub-contractors', SUPPLIERS.copperline.name, 'Electrical installation', (9_100 + ((m * 53) % 9) * 420).toFixed(2)]);
  }
  return rows;
}
