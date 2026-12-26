import { describe, expect, it } from 'vitest';
import { STEP, limitOf } from '@/components/list';
import { Fields } from '@/server/act';
import { query } from '@/server/session';
import { asked, decoded, oneOf } from '@/lib/pick';

// People type addresses, share them cut short, and try things. A page that can't make sense of one shows what it usually shows.
describe('what an address or a form asks for', () => {
  it('is only ever something on the list', () => {
    const views = { held: 1, paid: 2 };
    expect([oneOf(views, 'held'), oneOf(views, 'paid')]).toEqual(['held', 'paid']);
    for (const odd of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'Held', '', null, undefined]) expect(oneOf(views, odd), String(odd)).toBeUndefined();
  });
  it('loses the one character that the database can\'t hold', async () => {
    expect(asked('https://books.example/api/reports/x?q=a%00b&format=csv&%25=1')).toEqual({ q: 'ab', format: 'csv', '%': '1' });
    expect(await query(Promise.resolve({ q: 'a\0b', view: ['held', 'paid'], month: '\0', none: undefined }))).toEqual({ q: 'ab', view: 'held' });
    const f = new FormData(); f.set('name', ' Ada\0 Birch '); expect(new Fields(f).text('name')).toBe('Ada Birch');
  });
  it('is left as it is when its percent signs mean nothing', () => { expect(['100%', '%E0%A4%A', 'a%20b', '50%25'].map(decoded)).toEqual(['100%', '%E0%A4%A', 'a b', '50%']); });
  it('is a whole number of rows, within reason', () => {
    const rows = (n?: string, ...o: number[]) => limitOf(n === undefined ? {} : { n }, ...o);
    for (const odd of [undefined, '', '0', '-5', 'NaN', '1e-9', 'x', '25.5']) expect(rows(odd), String(odd)).toBe(STEP);
    expect([rows('120'), rows('120.7'), rows('1e99'), rows('Infinity'), rows('500', STEP, 200), rows('3', 10, 200)]).toEqual([120, 120, 3000, 3000, 200, 10]);
  });
});
