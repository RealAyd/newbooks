import { describe, expect, it } from 'vitest';
import { type Asked, type Layout, bacsDays, lettersFor, makeFile } from '@/server/paying/files';

// Each layout is read back here by position, from the tables its bank publishes, and not with the code that wrote it.
const payees = [
  { name: 'Red Sky Ltd', sort: '090222', account: '55667788', amount: 150_000, reference: 'RUN-00012' },
  { name: 'Müller & Søn, O’Neill (Leeds) Limited', sort: '151000', account: '12345678', amount: 5, reference: 'RUN-00012' },
];
const ask = (layout: Layout, o: Partial<Asked> = {}): Asked => ({ layout, number: 'RUN-00012', asOne: false, from: { name: 'Calder & Finch Ltd', sort: '090122', account: '11223344', serviceUser: '888888' }, day: '2026-10-16', today: '2026-10-14', payees, random: (n) => 'K7QX2M'.slice(0, n), ...o });
const lines = (t: string) => { expect(t.endsWith('\r\n')).toBe(true); return t.slice(0, -2).split('\r\n'); };
const fields = (l: string) => { const f = l.split(','); expect(f).toHaveLength(85); return Object.fromEntries(f.map((v, i) => [i + 1, v] as const).filter(([, v]) => v)); };

describe('the file for NatWest, Royal Bank of Scotland and Ulster Bank', () => {
  it('has a line of 85 fields for each payment', () => {
    const f = makeFile(ask('natwest'));
    expect(f).toMatchObject({ name: 'RUN-00012.txt', type: 'text/plain', day: '2026-10-16', asOne: false });
    expect(lines(f.text).map(fields)).toEqual([
      { 4: '01', 9: 'RUN-00012', 13: '09012211223344', 17: '1500.00', 19: '16102026', 25: '090222', 31: '55667788', 33: 'Red Sky Ltd', 37: 'RUN-00012' },
      { 4: '01', 9: 'RUN-00012', 13: '09012211223344', 17: '0.05', 19: '16102026', 25: '151000', 31: '12345678', 33: 'Muller & Son ONeil', 37: 'RUN-00012' },
    ]);
  });
  it('can leave the account as one amount, and hides pay from people who may not see it', () => {
    const [first, ...rest] = lines(makeFile(ask('natwest', { asOne: true, wages: true })).text).map(fields);
    expect(first).toEqual({ 4: '08', 7: 'Y', 9: 'RUN-00012', 13: '09012211223344', 19: '16102026' });
    expect(rest).toEqual([{ 4: '09', 16: 'GBP', 17: '1500.00', 25: '090222', 31: '55667788', 33: 'Red Sky Ltd', 37: 'RUN-00012' }, { 4: '09', 16: 'GBP', 17: '0.05', 25: '151000', 31: '12345678', 33: 'Muller & Son ONeil', 37: 'RUN-00012' }]);
    // The bank's own example of a first line, with its values changed for ours, comma for comma.
    expect(lines(makeFile(ask('natwest', { asOne: true, wages: true })).text)[0]).toBe(',,,08,,,Y,,RUN-00012,,,,09012211223344,,,,,,16102026,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,');
  });
  it('is dated today when the day has passed, and named afresh when it is made again', () => {
    const f = makeFile(ask('natwest', { day: '2026-10-01', before: 2 }));
    expect([f.day, f.name, fields(lines(f.text)[0])[19]]).toEqual(['2026-10-14', 'RUN-00012-3.txt', '14102026']);
  });
});

describe('the file for Santander Connect', () => {
  it('has the fields Santander asks for, with longer names and no ampersand', () => {
    expect(lines(makeFile(ask('santander')).text).map(fields)[1]).toEqual({ 4: '01', 9: 'RUN-00012', 13: '09012211223344', 17: '0.05', 19: '16102026', 25: '151000', 31: '12345678', 33: 'Muller and Son O\'Neill (Leeds) Limi', 37: 'RUN-00012' });
    // Santander has no mark for pay that is to be hidden, and refuses a file with something in a field it doesn't use.
    expect(fields(lines(makeFile(ask('santander', { asOne: true, wages: true })).text)[0])).toEqual({ 4: '08', 9: 'RUN-00012', 13: '09012211223344', 19: '16102026' });
  });
});

describe('the file for HSBCnet', () => {
  const read = (t: string) => { const [head, ...rows] = lines(t).map((l) => l.split(',')); return rows.map((r) => { expect(r).toHaveLength(head.length); return Object.fromEntries(head.map((h, i) => [h, r[i]])); }); };
  it('has headings, and a batch of its own for each payment that is to show by itself', () => {
    const f = makeFile(ask('hsbc', { day: '2026-10-14' })), rows = read(f.text);
    expect(f).toMatchObject({ name: 'RUN-00012.csv', type: 'text/csv', day: '2026-10-14' });
    expect(rows[0]).toEqual({ 'Transaction Type': 'URNS', 'Remitter Batch Reference': 'RUN-00012/1', 'Customer Reference': 'RUN-00012', 'DebtorAgent ClearingMmbrid': '090122', 'Debit Account Number': '11223344', 'Debtor Country': 'GB', 'Beneficiary Name': 'Red Sky Ltd', 'CreditorAgent ClearingMmbrid': '090222', 'Beneficiary Account Number': '55667788', 'Transaction Amount': '1500.00', 'Payment Currency': 'GBP', 'Value Date (YYYYMMDD)': '20261014', 'PAYMENT DETAILS 1': 'RUN-00012' });
    expect(rows.map((r) => r['Remitter Batch Reference'])).toEqual(['RUN-00012/1', 'RUN-00012/2']);
    expect(new Set(read(makeFile(ask('hsbc', { day: '2026-10-14', asOne: true })).text).map((r) => r['Remitter Batch Reference']))).toEqual(new Set(['RUN-00012']));
  });
  it('is only made on the day', () => {
    expect(() => makeFile(ask('hsbc'))).toThrow('HSBC only takes a file on the day it is to be paid. Download this one on 16 Oct 2026.');
    expect(makeFile(ask('hsbc', { day: '2026-10-12' })).day).toBe('2026-10-14');
  });
});

describe('the Bacs file', () => {
  const at = (l: string, from: number, to: number) => l.slice(from - 1, to);
  it('has every record at its length, with each part where Standard 18 puts it', () => {
    const f = makeFile(ask('bacs')), [vol, h1, h2, uhl, a, b, contra, e1, e2, utl, ...more] = lines(f.text);
    expect(more).toEqual([]); expect(f).toMatchObject({ day: '2026-10-16', asOne: true });
    expect([vol, h1, h2, uhl, e1, e2, utl].map((l) => l.length)).toEqual(Array(7).fill(80)); expect([a, b, contra].map((l) => l.length)).toEqual([100, 100, 100]);
    expect([at(vol, 1, 4), at(vol, 5, 10), at(vol, 11, 41).trim(), at(vol, 42, 47), at(vol, 80, 80)]).toEqual(['VOL1', 'K7QX2M', '', '888888', '1']);
    // Made on Wednesday 14 October, day 287. Bacs works on it on the 15th and it can be written over from the 16th.
    expect([at(h1, 1, 5), at(h1, 6, 11), at(h1, 12, 15), at(h1, 16, 21), at(h1, 22, 27), at(h1, 28, 35), at(h1, 42, 47), at(h1, 48, 53), at(h1, 55, 60)]).toEqual(['HDR1A', '888888', 'S  1', '888888', 'K7QX2M', '00010001', ' 26287', ' 26289', '000000']);
    expect([at(h2, 1, 15), at(h2, 51, 52)]).toEqual(['HDR2F0200000100', '00']);
    expect([at(uhl, 1, 4), at(uhl, 5, 10), at(uhl, 11, 16), at(uhl, 21, 22), at(uhl, 23, 28), at(uhl, 29, 37), at(uhl, 38, 40)]).toEqual(['UHL1', ' 26288', '999999', '00', '000000', '1 DAILY  ', '001']);
    expect([at(a, 1, 6), at(a, 7, 14), at(a, 15, 15), at(a, 16, 17), at(a, 18, 23), at(a, 24, 31), at(a, 32, 35), at(a, 36, 46), at(a, 47, 64), at(a, 65, 82), at(a, 83, 100)]).toEqual(['090222', '55667788', '0', '99', '090122', '11223344', '    ', '00000150000', 'CALDER & FINCH LTD', 'RUN-00012         ', 'RED SKY LTD       ']);
    expect(at(b, 83, 100)).toBe('MULLER & SON ONEIL');
    expect([at(contra, 1, 14), at(contra, 16, 17), at(contra, 18, 31), at(contra, 36, 46), at(contra, 47, 64).trim(), at(contra, 65, 82), at(contra, 83, 100)]).toEqual(['09012211223344', '17', '09012211223344', '00000150005', 'RUN-00012', 'CONTRA            ', 'CALDER & FINCH LTD']);
    expect([e1.slice(4), e2.slice(4)]).toEqual([h1.slice(4), h2.slice(4)]);
    expect([at(utl, 5, 17), at(utl, 18, 30), at(utl, 31, 37), at(utl, 38, 44)]).toEqual(['0000000150005', '0000000150005', '0000001', '0000002']);
  });
  it('marks pay with the four characters that HMRC looks for, and nothing else', () => {
    expect(lines(makeFile(ask('bacs', { wages: true })).text)[4].slice(31, 35)).toBe('/K7Q');
  });
  it('allows three working days, around weekends and bank holidays', () => {
    expect(bacsDays('2026-10-16', '2026-10-14')).toEqual({ sent: '2026-10-14', worked: '2026-10-15', paid: '2026-10-16' });
    expect(bacsDays('2026-10-15', '2026-10-14').paid).toBe('2026-10-16');
    expect(bacsDays('2026-10-18', '2026-10-10')).toEqual({ sent: '2026-10-14', worked: '2026-10-15', paid: '2026-10-16' });
    // Friday 25 December 2026 is a bank holiday, and Monday 28 stands in for Boxing Day.
    expect(bacsDays('2026-12-25', '2026-12-24')).toEqual({ sent: '2026-12-24', worked: '2026-12-29', paid: '2026-12-30' });
    expect(bacsDays('2026-12-24', '2026-12-19')).toEqual({ sent: '2026-12-22', worked: '2026-12-23', paid: '2026-12-24' });
  });
  it('needs a service user number', () => { expect(() => makeFile(ask('bacs', { from: { name: 'X', sort: '090122', account: '11223344' } }))).toThrow('service user number'); });
});

describe('what no file is made with', () => {
  const one = (o: Partial<(typeof payees)[number]>) => () => makeFile(ask('natwest', { payees: [{ ...payees[0], ...o }] }));
  it('says who can\'t go in it, and why', () => {
    expect(one({ sort: '' })).toThrow('Red Sky Ltd has no UK sort code and account number');
    expect(one({ amount: 0 })).toThrow('£0.00'); expect(one({ amount: 1_000_000_01 })).toThrow('more than £1,000,000, the most that a Faster Payment carries');
    expect(one({ amount: 1_000_000_00 })).not.toThrow();
    expect(one({ name: '株式会社' })).toThrow('only takes plain letters and numbers');
    expect(() => makeFile(ask('natwest', { payees: [] }))).toThrow('nobody to pay');
    expect(() => makeFile(ask('santander', { from: { name: 'X', sort: '', account: '' } }))).toThrow('The account you pay from needs its sort code');
  });
  it('keeps a comma, a new line or a quote in a name from moving the fields', () => {
    expect(lettersFor('natwest', 'A, B\r\n01,"C"', 18)).toBe('A B 01 C'); expect(lettersFor('hsbc', '=HYPERLINK("x"),Y', 35)).toBe('HYPERLINK( x ) Y');
  });
  it('leaves the plain list as it always was', () => {
    const f = makeFile(ask('list'));
    expect([f.name, f.text]).toEqual(['RUN-00012 payments.csv', '\uFEFFName,Sort code,Account number,Amount,Reference\r\nRed Sky Ltd,09-02-22,55667788,1500.00,RUN-00012\r\n"Müller & Søn, O’Neill (Leeds) Limited",15-10-00,12345678,0.05,RUN-00012\r\n']);
  });
});
