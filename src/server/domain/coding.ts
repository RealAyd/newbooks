import type { Ctx } from '../context';
import type { Account } from './ledger';

/** Words that point at an account code. History for the supplier is always tried first. */
const HINTS: [RegExp, string][] = [
  [/\b(licen[cs]e|subscription|software|saas|cloud|hosting|adobe|microsoft|autodesk)\b/i, '7110'],
  [/\b(monitor|keyboard|mouse|headset|webcam|cable|dock|printer|tablet|usb)s?\b/i, '7100'],
  [/\b(laptop|server|workstation|desktop computer)s?\b/i, '0020'],
  [/\b(chair|desk|furniture|shelving|cabinet)s?\b/i, '0030'],
  [/\b(broadband|phone|mobile|telephone|internet|line rental)s?\b/i, '7120'],
  [/\b(electric\w*|gas|water|energy|kwh|heating)\b/i, '7020'],
  [/\b(clean\w*|waste|hygiene|refuse)\b/i, '7040'],
  [/\b(repair|maintenance|boiler|plumb\w*|roof|lift|electrician|decorat\w*|gutter)s?\b/i, '7030'],
  [/\brent\b/i, '7000'], [/\b(rates|council)\b/i, '7010'],
  [/\b(train|rail|flight|hotel|mileage|taxi|parking|travel)\b/i, '7200'],
  [/\b(dinner|lunch|hospitality|entertain\w*)\b/i, '7210'],
  [/\b(solicitor|legal|consult\w*)\b/i, '7300'], [/\b(audit|accountancy|payroll service)\b/i, '7310'], [/\binsurance|premium\b/i, '7320'],
  [/\b(advert\w*|marketing|campaign|exhibition|brochure)\b/i, '7400'],
  [/\b(paper|stationery|toner|pens?|envelopes?|kitchen supplies)\b/i, '7600'],
  [/\b(course|training|workshop|certification)\b/i, '6040'], [/\b(recruit\w*|placement fee|vacancy)\b/i, '6030'], [/\b(agency|temp(orary)? (staff|worker))\b/i, '6050'],
  [/\b(hire|scaffold\w*|plant)\b/i, '5020'], [/\b(subcontract\w*|labour|install\w*|joinery|electrical works)\b/i, '5010'],
  [/\b(timber|plaster\w*|paint|steel|flooring|materials|board|fixings|glass|partition)s?\b/i, '5000'],
  [/\b(textbook|exercise book|classroom|lab(oratory)?)s?\b/i, '5100'], [/\bexam\w*\b/i, '5110'], [/\b(meal|catering|food)s?\b/i, '5130'],
];

export interface Suggestion { accountId: string; code: string; name: string; why: string }
export async function suggestAccount(ctx: Ctx, description: string, supplierId?: string | null): Promise<Suggestion | null> {
  const words = [...tokens(description)];
  if (supplierId && words.length) {
    // The same supplier, a line that shares a meaningful word, and what someone coded it to before.
    const [h] = await ctx.db.q<{ id: string; code: string; name: string; n: number }>(
      `select a.id, a.code, a.name, count(*) as n from ap_invoice_lines l join ap_invoices i on i.id = l.invoice_id join accounts a on a.id = l.account_id
       where l.org_id = $1 and i.supplier_id = $2 and i.status in ('posted','paid') and a.active
         and exists (select 1 from unnest($3::text[]) w where lower(l.description) like '%' || w || '%')
       group by a.id order by n desc, max(i.invoice_date) desc, a.code limit 1`, [ctx.org.id, supplierId, words.filter((w) => w.length > 3)]);
    if (h) return { accountId: h.id, code: h.code, name: h.name, why: `Used ${h.n} time${h.n === 1 ? '' : 's'} before for this supplier` };
  }
  for (const [re, code] of HINTS) if (re.test(description)) {
    const [a] = await ctx.db.q<Account>('select * from accounts where org_id = $1 and code = $2 and active', [ctx.org.id, code]);
    if (a) return { accountId: a.id, code: a.code, name: a.name, why: `Suggested from "${re.exec(description)![0].toLowerCase()}"` };
  }
  if (supplierId) {
    const [d] = await ctx.db.q<Account>('select a.* from suppliers s join accounts a on a.id = s.default_account_id where s.org_id = $1 and s.id = $2 and a.active', [ctx.org.id, supplierId]);
    if (d) return { accountId: d.id, code: d.code, name: d.name, why: 'The usual account for this supplier' };
  }
  return null;
}

const STOP = new Set(['the', 'and', 'for', 'with', 'per', 'each', 'ltd', 'inch', 'of', 'to', 'a', 'in', 'at', 'on']);
export function tokens(s: string): Set<string> {
  return new Set(s.toLowerCase().split(/[^a-z0-9]+/).map((w) => (w.length > 3 ? w.replace(/s$/, '') : w)).filter((w) => w.length > 1 && !STOP.has(w)));
}
export function similarity(a: string, b: string): number {
  const x = tokens(a), y = tokens(b);
  if (!x.size || !y.size) return 0;
  let n = 0;
  for (const w of x) if (y.has(w)) n++;
  return n / Math.min(x.size, y.size);
}

const MONTHS = 'january|february|march|april|may|june|july|august|september|october|november|december';
/** How VAT that is part of a cost is described. It is the same kind of thing as the cost it belongs to. */
export const VAT_KEPT = 'VAT that can\'t be reclaimed', VAT_BACK = 'VAT accrued and now reclaimed';
const INSIDE = new RegExp(`^(${VAT_KEPT}|${VAT_BACK}): `);
/** A description without the month or reference that makes each entry different: "Electricity, July 2026" is "Electricity". */
export const plain = (s: string): string => s.replace(INSIDE, '').replace(new RegExp(`,?\\s*\\b((for|to)\\s+)?(${MONTHS})\\s+\\d{4}\\b`, 'gi'), '').replace(/\b[A-Z]{2,4}-\d+\b/g, '').replace(/\s+/g, ' ').replace(/[\s,:]+$/, '').trim() || s;
const SHORT = 'jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec', TIMES = new RegExp(`\\d+(st|nd|rd|th)\\b|\\b(${MONTHS}|${SHORT})\\b`, 'g');
/** Two entries are the same kind of thing if they differ only by date, month or number. */
export const kindOf = (s: string): string => plain(s).toLowerCase().replace(TIMES, ' ').replace(/[^a-z ]+/g, ' ').replace(/\s+/g, ' ').trim();
