-- A delivery can be put right after it was recorded: it was counted wrong, or some of it went back. What comes off it is a note of its
-- own that names the one it corrects, with quantities below nothing, so what was first recorded always stays as it was.
alter table grns add column corrects uuid, add column went_back boolean not null default false;
alter table grns add constraint grns_corrects_fkey foreign key (org_id, corrects) references grns(org_id, id), add constraint grns_went_back_check check (corrects is not null or not went_back);
create index grns_corrects on grns (corrects) where corrects is not null;
alter table grn_lines drop constraint grn_lines_qty_check;
alter table grn_lines add constraint grn_lines_qty_check check (qty <> 0);
create function grn_lines_sound() returns trigger language plpgsql as $$
begin
  if (new.qty < 0) <> ((select corrects from grns where id = new.grn_id) is not null) then raise exception 'NB: Only a correction takes something off a delivery.'; end if;
  if new.qty < 0 and (select sum(qty) from grn_lines where po_line_id = new.po_line_id) < 0 then raise exception 'NB: More can''t come off an order than was delivered on it.'; end if;
  return null;
end $$;
create trigger grn_lines_sound after insert on grn_lines for each row execute function grn_lines_sound();

-- What came on an order and won't be billed, so nothing is kept in the accounts for its bill any more. Less than nothing is what was
-- billed, isn't here, and won't be credited.
alter table po_lines add column not_billed numeric(14,3) not null default 0;
-- A bill that NewBooks stopped by itself, because more was billed on it than is here. It goes on by itself once that is put right.
alter table ap_invoices add column short boolean not null default false, add constraint ap_invoices_short_check check (disputed or not short);

create or replace view po_line_position as
select l.org_id, l.id as po_line_id, l.po_id, l.line_no, l.description, l.qty, l.unit_price, l.tax_code, l.account_id, l.fund_id,
  o.number as po_number, o.date as po_date, o.supplier_id, o.department_id, o.status as po_status,
  coalesce((select sum(g.qty) from grn_lines g where g.po_line_id = l.id), 0) as received,
  coalesce((select sum(case when i.kind = 'credit_note' then -il.qty else il.qty end) from ap_invoice_lines il join ap_invoices i on i.id = il.invoice_id
    where il.po_line_id = l.id and i.status in ('posted','paid')), 0) as invoiced, l.cost_vat_rate, o.currency, l.fx_unit_price, l.not_billed
from po_lines l join purchase_orders o on o.id = l.po_id;

create or replace view po_line_positions as
select l.org_id, l.id as po_line_id, l.po_id, l.line_no, l.description, l.qty, l.unit_price, l.tax_code, l.account_id, l.fund_id,
  o.number as po_number, o.date as po_date, o.supplier_id, o.department_id, o.status as po_status, coalesce(g.qty, 0) as received, coalesce(b.qty, 0) as invoiced, l.cost_vat_rate, l.not_billed
from po_lines l join purchase_orders o on o.id = l.po_id
  left join (select org_id, po_line_id, sum(qty) as qty from grn_lines group by org_id, po_line_id) g on g.org_id = l.org_id and g.po_line_id = l.id
  left join (select il.org_id, il.po_line_id, sum(case when i.kind = 'credit_note' then -il.qty else il.qty end) as qty from ap_invoice_lines il join ap_invoices i on i.id = il.invoice_id
    where il.po_line_id is not null and i.status in ('posted','paid') group by il.org_id, il.po_line_id) b on b.org_id = l.org_id and b.po_line_id = l.id;
