import type { Db } from './db/client';
import type { Day } from '@/lib/dates';

export const ROLES = {
  finance_assistant: 'Finance assistant', management_accountant: 'Management accountant', finance_manager: 'Finance manager',
  finance_director: 'Finance director', ceo: 'Chief executive', practice_accountant: 'Accountant in practice',
  budget_holder: 'Budget holder', staff: 'Staff', auditor: 'Auditor', supplier: 'Supplier',
} as const;
export type Role = keyof typeof ROLES;

const FINANCE_VIEW = ['ledger.view', 'purchasing.view', 'ap.view', 'ar.view', 'bank.view', 'budget.view', 'contracts.view', 'assets.view', 'stock.view', 'tax.view', 'reports.view', 'documents.view', 'education.view', 'assistant.use'] as const;
const REQUEST = ['req.create', 'grn.record'] as const;

const GRANTS = {
  finance_assistant: [...FINANCE_VIEW, ...REQUEST, 'ap.process', 'ar.process', 'bank.process', 'pay.prepare', 'messages.manage', 'journal.draft', 'documents.add', 'stock.edit'],
  management_accountant: [...FINANCE_VIEW, ...REQUEST, 'stock.edit', 'stock.adjust', 'ap.process', 'ar.process', 'bank.process', 'pay.prepare', 'messages.manage', 'journal.draft', 'documents.add', 'budget.edit', 'contracts.edit', 'assets.edit', 'tax.edit', 'packs.edit', 'education.edit', 'migration.run', 'audit.view', 'payroll.view', 'payroll.run'],
  finance_manager: [...FINANCE_VIEW, ...REQUEST, 'stock.edit', 'stock.adjust', 'req.approve', 'ap.process', 'ap.override', 'ar.process', 'bank.process', 'pay.prepare', 'pay.approve', 'messages.manage', 'journal.draft', 'journal.approve', 'documents.add', 'budget.edit', 'budget.approve', 'contracts.edit', 'assets.edit', 'tax.edit', 'tax.file', 'packs.edit', 'education.edit', 'education.approve', 'migration.run', 'period.close', 'audit.view', 'audit.answer', 'suppliers.bank', 'settings.manage', 'payroll.view', 'payroll.run', 'payroll.approve'],
  finance_director: [...FINANCE_VIEW, ...REQUEST, 'stock.edit', 'stock.adjust', 'req.approve', 'ap.process', 'ap.override', 'ar.process', 'bank.process', 'pay.prepare', 'pay.approve', 'messages.manage', 'journal.draft', 'journal.approve', 'documents.add', 'budget.edit', 'budget.approve', 'contracts.edit', 'assets.edit', 'tax.edit', 'tax.file', 'packs.edit', 'education.edit', 'education.approve', 'migration.run', 'period.close', 'audit.view', 'audit.answer', 'suppliers.bank', 'settings.manage', 'payroll.view', 'payroll.run', 'payroll.approve'],
  ceo: [...FINANCE_VIEW, ...REQUEST, 'req.approve', 'pay.approve', 'budget.approve', 'payroll.view', 'payroll.approve'],
  practice_accountant: [...FINANCE_VIEW, 'journal.draft', 'documents.add', 'tax.edit', 'tax.file', 'assets.edit', 'packs.edit', 'migration.run', 'audit.view', 'audit.answer', 'payroll.view', 'payroll.run'],
  budget_holder: [...REQUEST, 'req.approve', 'purchasing.view', 'budget.own'],
  staff: [...REQUEST, 'purchasing.view'],
  auditor: [...FINANCE_VIEW, 'audit.view', 'audit.request', 'payroll.view'],
  supplier: ['portal.view'],
} as const satisfies Record<Role, readonly string[]>;
export type Permission = (typeof GRANTS)[Role][number];
export const can = (role: Role, p: Permission): boolean => (GRANTS[role] as readonly string[]).includes(p);

export interface Org { id: string; name: string; sector: 'business' | 'academy' | 'charity'; year_start_month: number; modules: string[]; vat_number: string | null; company_number: string | null; address: string | null; email: string | null; settings: Record<string, any> }
export interface Ctx {
  db: Db; org: Org; today: Day;
  userId: string | null; userName: string; role: Role;
  departmentId: string | null; supplierId: string | null; approvalLimit: number;
  /** Their password was set by someone else. They choose their own before anything else. */
  temporary?: boolean;
  /** Set when NewBooks acts by itself. The audit log then names NewBooks, not the person whose click set it off. */
  system?: boolean;
  /** Set inside inTx, where this organisation's other changes are already waiting. */
  changing?: boolean;
}

/** One person runs everything here and has said so. They may approve what they prepared, for as long as nobody else could. */
export const byOnePerson = (o: Pick<Org, 'settings'>): boolean => o.settings?.alone === true;

/** A problem the user can understand and fix. Anything else is a bug and is not shown to them. */
export class UserError extends Error { override name = 'UserError'; }
export class Forbidden extends UserError { override name = 'Forbidden'; }
/** Something has happened since the page was shown that changes what the person is deciding, so they are shown it again. */
export class LookAgain extends UserError { override name = 'LookAgain'; }

export function need(ctx: Ctx, p: Permission): void {
  if (!can(ctx.role, p)) throw new Forbidden(`Your role (${ROLES[ctx.role]}) doesn't allow this.`);
}
export const allowed = (ctx: Ctx, p: Permission): boolean => can(ctx.role, p);
export const asSystem = (ctx: Ctx): Ctx => ({ ...ctx, system: true });
/**
 * Makes a change that is saved completely or not at all. One organisation's changes happen one after another, so two people can never
 * match, approve or pay the same thing at the same moment, and no two changes can each wait for the other. Reading is not held up.
 */
export const inTx = <T>(ctx: Ctx, fn: (c: Ctx) => Promise<T>): Promise<T> => ctx.db.tx(async (d) => {
  if (!ctx.changing) await d.q('select pg_advisory_xact_lock(hashtextextended($1, 0))', [ctx.org.id]);
  return fn({ ...ctx, db: d, changing: true });
});

/** Reads a whole report from one moment, so its totals agree with its detail even while other people are posting. */
export const still = <T>(ctx: Ctx, fn: (c: Ctx) => Promise<T>): Promise<T> => ctx.db.snapshot((d) => fn({ ...ctx, db: d }));

export const MODULES = {
  purchasing: { name: 'Purchasing', what: 'Requisitions, quotes, approvals, purchase orders, goods received and commitments' },
  payables: { name: 'Accounts payable', what: 'Invoice capture, matching, payment runs, remittances and supplier enquiries' },
  receivables: { name: 'Accounts receivable', what: 'Invoicing, collection, chasing, disputes and receipt allocation' },
  banking: { name: 'Banking', what: 'Bank feeds, statement import, card payments from Stripe, reconciliation and cash forecast' },
  budgeting: { name: 'Budgeting', what: 'Budgets, transfers, commitments, forecast and scenarios' },
  contracts: { name: 'Contracts', what: 'Register, notice dates, renewal decisions and licence use' },
  assets: { name: 'Assets', what: 'Register, depreciation, verification and disposal' },
  stock: { name: 'Stock', what: 'Items held to sell or use, what they cost, counts, and asking for more before they run out' },
  payroll: { name: 'Payroll', what: 'Pay, PAYE, pensions, statutory pay, payslips, and what is owed to HMRC' },
  tax: { name: 'Tax', what: 'VAT returns, the corporation tax estimate, and a company\'s yearly accounts and tax return' },
  education: { name: 'Education', what: 'Restricted funds and individually assessed bursaries' },
  audit: { name: 'Audit', what: 'Evidence retrieval, sampling and audit requests' },
  migration: { name: 'Migration', what: 'Opening balances and open items, from files or read from Xero, rehearsed before they are committed' },
} as const;
export type Module = keyof typeof MODULES;
export const hasModule = (org: Org, m: Module): boolean => org.modules.includes(m);
/** The currencies other than pounds that the organisation has switched on. Nothing about currencies is shown until there is one. */
export const currenciesOf = (org: Pick<Org, 'settings'>): string[] => (Array.isArray(org.settings?.currencies) ? org.settings.currencies : []);
export const usesCurrencies = (org: Pick<Org, 'settings'>): boolean => currenciesOf(org).length > 0;
