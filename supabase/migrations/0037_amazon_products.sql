-- Amazon product metadata (SKU -> ASIN, title, image) for the Contribution
-- dashboard. Synced from the FBA Inventory + Catalog Items APIs.

create table amazon_products (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations (id) on delete cascade,
  sku text not null,
  asin text,
  title text,
  image_url text,
  updated_at timestamptz not null default now(),
  unique (organization_id, sku)
);

alter table amazon_products enable row level security;

create policy "admins can view amazon products"
  on amazon_products for select to authenticated
  using (
    exists (
      select 1 from organization_members m
      where m.organization_id = amazon_products.organization_id
        and m.user_id = auth.uid()
        and m.role in ('owner', 'admin')
    )
  );
