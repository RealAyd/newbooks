import { need } from '@/server/context';
import { COLUMNS } from '@/server/domain/pay-import';
import { file, forMe } from '@/server/serve';
import { toCsv } from '@/lib/csv';

/** An empty file of people with every heading NewBooks reads. */
export const GET = (): Promise<Response> => forMe(async (c) => { need(c, 'payroll.run'); return file('People for payroll.csv', 'text/csv; charset=utf-8', Buffer.from(toCsv([COLUMNS.map((x) => x.label)]))); });
