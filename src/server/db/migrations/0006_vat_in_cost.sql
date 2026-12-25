-- VAT that can't be reclaimed is part of what something costs: all of it for an organisation that isn't registered,
-- and some of it, such as VAT on entertaining, for one that is.

-- An order line keeps the rate it was requested with, in hundredths of a percent, so its commitment, its accrual and
-- what the invoice clears always agree. An invoice line keeps the amount, which VAT returns leave out.
alter table requisition_lines add column cost_vat_rate integer not null default 0 check (cost_vat_rate between 0 and 10000);
alter table po_lines add column cost_vat_rate integer not null default 0 check (cost_vat_rate between 0 and 10000);
alter table ap_invoice_lines add column cost_vat bigint not null default 0;
update ap_invoice_lines l set cost_vat = l.vat from accounts a, ap_invoices i where a.id = l.account_id and i.id = l.invoice_id and a.vat_blocked and i.status in ('posted', 'paid');

-- What a quantity costs. The same sum as costOf() in src/server/domain/tax-codes.ts.
create function nb_cost(qty numeric, price bigint, vat_rate integer) returns bigint language sql immutable parallel safe as
  $$ select round(round(qty * price) * (10000 + vat_rate) / 10000)::bigint $$;

create or replace view po_line_position as
select l.org_id, l.id as po_line_id, l.po_id, l.line_no, l.description, l.qty, l.unit_price, l.tax_code, l.account_id, l.fund_id,
  o.number as po_number, o.date as po_date, o.supplier_id, o.department_id, o.status as po_status,
  coalesce((select sum(g.qty) from grn_lines g where g.po_line_id = l.id), 0) as received,
  coalesce((select sum(case when i.kind = 'credit_note' then -il.qty else il.qty end) from ap_invoice_lines il join ap_invoices i on i.id = il.invoice_id
    where il.po_line_id = l.id and i.status in ('posted','paid')), 0) as invoiced, l.cost_vat_rate
from po_lines l join purchase_orders o on o.id = l.po_id;

create or replace view po_line_positions as
select l.org_id, l.id as po_line_id, l.po_id, l.line_no, l.description, l.qty, l.unit_price, l.tax_code, l.account_id, l.fund_id,
  o.number as po_number, o.date as po_date, o.supplier_id, o.department_id, o.status as po_status, coalesce(g.qty, 0) as received, coalesce(b.qty, 0) as invoiced, l.cost_vat_rate
from po_lines l join purchase_orders o on o.id = l.po_id
  left join (select org_id, po_line_id, sum(qty) as qty from grn_lines group by org_id, po_line_id) g on g.org_id = l.org_id and g.po_line_id = l.id
  left join (select il.org_id, il.po_line_id, sum(case when i.kind = 'credit_note' then -il.qty else il.qty end) as qty from ap_invoice_lines il join ap_invoices i on i.id = il.invoice_id
    where il.po_line_id is not null and i.status in ('posted','paid') group by il.org_id, il.po_line_id) b on b.org_id = l.org_id and b.po_line_id = l.id;
