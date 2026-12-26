import { expect, type Browser, type Page } from '@playwright/test';
import { paper } from '../src/lib/pdf';
import { money } from '../src/lib/money';

/** Signs in as one of the demonstration's people, in a browser of their own. */
export async function as(browser: Browser, name: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  page.on('pageerror', (e) => { throw e; });
  await page.goto('/login');
  const more = page.getByText('More people, a school trust, a bakery and a joiner');
  const button = page.getByRole('button', { name });
  if (!(await button.first().isVisible())) await more.click();
  await button.first().click();
  await page.waitForURL((u) => u.pathname !== '/login');
  return page;
}
/** Waits for the notice in the corner that confirms a change. */
export const said = (page: Page, text: string | RegExp) => expect(page.locator('.notices')).toContainText(text);

/**
 * Something happens at the demonstration's bank, and its lines are fetched. The current account's lines come by themselves, so a story
 * makes them happen on the practice bank's own page, as a person showing NewBooks to somebody would.
 */
export async function atTheBank(page: Page, rows: { text: string; amount: string; out?: boolean; on?: string }[]): Promise<void> {
  for (const r of rows) {
    await page.goto('/connect/practice/bank');
    if (r.on) await page.getByLabel('On', { exact: true }).fill(r.on);
    await page.getByLabel('What the statement says').fill(r.text); await page.getByLabel('Amount').fill(r.amount); await page.getByLabel('It was').selectOption({ label: r.out ? 'Paid out' : 'Paid in' });
    await page.getByRole('button', { name: 'Put it on the statement' }).click(); await said(page, 'It reaches NewBooks when the bank is next read.');
  }
  await page.goto('/banking'); await page.getByRole('button', { name: 'Fetch the latest lines' }).click();
}

/** An invoice as a supplier would send it. */
export function bill(o: { from: string; vat: string; ref: string; po?: string; date: string; item: string; qty: number; unit: number }): { name: string; mimeType: string; buffer: Buffer } {
  const net = Math.round(o.qty * o.unit), vat = Math.round(net / 5);
  return { name: `${o.ref}.pdf`, mimeType: 'application/pdf', buffer: paper({
    title: 'Invoice', from: { name: o.from, lines: [`VAT number ${o.vat}`] }, to: { name: 'Calder & Finch Ltd', lines: [] },
    meta: [['Invoice number', o.ref], ['Invoice date', o.date], ...(o.po ? [['Your order', o.po] as [string, string]] : [])],
    columns: [{ label: 'Description', w: 245 }, { label: 'Quantity', w: 55, right: true }, { label: 'Unit price', w: 75, right: true }, { label: 'VAT', w: 50, right: true }, { label: 'Net', w: 74, right: true }],
    rows: [[o.item, String(o.qty), money(o.unit), '20%', money(net)]], totals: [['Net total', money(net)], ['VAT', money(vat)], ['Total due', money(net + vat)]],
  }) };
}
/** A quote as a supplier would send it. */
export const quotation = (o: { from: string; ref: string; date: string; item: string; qty: number; unit: number }): { name: string; mimeType: string; buffer: Buffer } => {
  const net = Math.round(o.qty * o.unit), vat = Math.round(net / 5);
  return { name: `${o.ref}.pdf`, mimeType: 'application/pdf', buffer: paper({
    title: 'Quotation', from: { name: o.from, lines: [] }, to: { name: 'Calder & Finch Ltd', lines: [] }, meta: [['Quote number', o.ref], ['Date', o.date]],
    columns: [{ label: 'Description', w: 285 }, { label: 'Quantity', w: 60, right: true }, { label: 'Unit price', w: 77, right: true }, { label: 'Net', w: 77, right: true }],
    rows: [[o.item, String(o.qty), money(o.unit), money(net)]], totals: [['Subtotal', money(net)], ['VAT at 20%', money(vat)], ['Total', money(net + vat)]],
  }) };
};
