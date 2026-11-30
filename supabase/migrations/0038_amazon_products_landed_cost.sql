-- Per-product landed cost (USD) editable right on the Contribution
-- dashboard; falls back to the margins calculator when null.

alter table amazon_products add column if not exists landed_cost numeric;
