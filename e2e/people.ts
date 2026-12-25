import { expect, type Browser, type Page } from '@playwright/test';
import { paper } from '../src/lib/pdf';
import { money } from '../src/lib/money';

/** Signs in as one of the demonstration's people, in a browser of their own. */
export async function as(browser: Browser, name: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  page.on('pageerror', (e) => { throw e; });
  await page.goto('/login');
  const more = page.getByText('More people, a school trust and a bakery');
  const button = page.getByRole('button', { name });
  if (!(await button.first().isVisible())) await more.click();
  await button.first().click();
  await page.waitForURL((u) => u.pathname !== '/login');
  return page;
}
/** Waits for the notice in the corner that confirms a change. */
export const said = (page: Page, text: string | RegExp) => expect(page.locator('.notices')).toContainText(text);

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
