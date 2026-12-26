import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bakery, builders, newcomer, pages, sleeper } from '../accounts/samples';
import { type Filing, TEST_PACKAGE, accountsForm, envelope, nextTransaction } from '../../src/server/connect/companies-house';
import { el } from '../../src/server/connect/xml';

/** Writes sample messages for Companies House to a folder, for check.py to check with Companies House's own files. */
const to = process.argv[2];
if (!to) throw new Error('Say which folder to write to.');
rmSync(to, { recursive: true, force: true });
mkdirSync(to, { recursive: true });
const all = pages(), who = { user: '12345678901', password: 'presenter-code' }, out: Record<string, string> = {};
const of = (x: { company: Filing['company'] }): Filing['company'] => ({ number: x.company.number, name: x.company.name });
const sets: [string, Filing['company']][] = [['micro', of(bakery())], ['small', of(builders())], ['dormant', of(sleeper())], ['first', of(newcomer())]];
const [micro] = sets;
const filing = (set: string, company: Filing['company'], over: Partial<Filing> = {}): Filing => ({ company, code: 'A1B2C3', package: TEST_PACKAGE, submission: `T${set.slice(0, 3).toUpperCase()}01`.padEnd(6, '0'), signed: '2027-06-30', accounts: all[`${set}-public`], ...over });
const message = (x: Filing, o: { test?: boolean; transaction?: string; email?: string } = {}): string => envelope({ cls: 'Accounts', body: accountsForm(x), test: o.test ?? true, email: o.email }, o.transaction ?? nextTransaction(), who);
for (const [set, company] of sets) out[`good-accounts-${set}`] = message(filing(set, company));
out['good-accounts-with-profit'] = message(filing('small', sets[1][1], { accounts: all['small-with-profit'] }), { email: 'accounts@calder-finch.example' });
// A real filing carries the reference Companies House gave the software, and no test flag.
out['good-accounts-live'] = message(filing('micro', sets[0][1], { package: 'NB01' }), { test: false });
// A name with marks that Companies House doesn't take is sent with the nearest thing it does.
out['good-accounts-odd-name'] = message(filing('micro', { number: micro[1].number, name: 'Café “Nǐ hǎo” – 你好 Ltd™' }));
out['good-status'] = envelope({ cls: 'GetSubmissionStatus', body: el('GetSubmissionStatus', { xmlns: 'http://xmlgw.companieshouse.gov.uk' }, el('SubmissionNumber', 'TMIC01'), el('PresenterID', who.user)), test: true }, nextTransaction(), who);

// Each of these is wrong in one way, to show that the check would notice.
out['bad-code-too-short'] = message(filing('micro', micro[1], { code: 'A1B2C' }));
out['bad-submission-number-too-long'] = message(filing('micro', micro[1], { submission: 'TMIC001' }));
out['bad-transaction-number'] = message(filing('micro', micro[1]), { transaction: '17A9G' });
out['bad-not-a-test-package'] = message(filing('micro', micro[1], { package: 'NB01' }));
out['bad-test-package-in-a-real-filing'] = message(filing('micro', micro[1]), { test: false });
out['bad-first-line'] = message(filing('micro', micro[1], { accounts: all['micro-public'].replace('<?xml version="1.0"?>\n', '<?xml version="1.0" encoding="UTF-8"?>\n') }));
out['bad-members-copy'] = message(filing('micro', micro[1], { accounts: all['micro-members'] }));
out['bad-another-company'] = message(filing('micro', { number: '99012346', name: micro[1].name }));
out['bad-scottish-number-as-english'] = message(filing('first', { number: '00099012', name: 'Tarnwick Tool Library' }));
out['bad-not-signed'] = message(filing('micro', micro[1], { signed: '' as never }));
out['bad-class'] = message(filing('micro', micro[1])).replace('<Class>Accounts</Class>', '<Class>AA</Class>');
out['bad-presenter-in-clear'] = message(filing('micro', micro[1])).replace(/<SenderID>[0-9a-f]{32}<\/SenderID>/, `<SenderID>${who.user}</SenderID>`);
for (const [name, xml] of Object.entries(out)) writeFileSync(join(to, `${name}.xml`), xml);
console.log(`${Object.keys(out).length} messages written.`);
