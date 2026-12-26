-- What was charged for something that had already gone is given back in the month it was charged in, so a month can hold two lines for it.
alter table asset_depreciation drop constraint asset_depreciation_pkey;
alter table asset_depreciation add primary key (asset_id, journal_id);
-- Something that was sent back for a full credit cost nothing in the end.
alter table assets drop constraint assets_cost_check;
alter table assets add constraint assets_cost_check check (cost > 0 or (cost = 0 and disposed_on is not null));
