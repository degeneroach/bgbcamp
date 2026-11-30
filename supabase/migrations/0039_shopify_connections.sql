-- Shopify OAuth connections (one per org for now). Holds the Admin API
-- access token obtained via the app-install handshake. RLS is enabled with
-- NO policies on purpose: only the service-role server code can touch it.

create table shopify_connections (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations (id) on delete cascade,
  shop_domain text not null,
  access_token text not null,
  scopes text,
  updated_at timestamptz not null default now(),
  unique (organization_id)
);

alter table shopify_connections enable row level security;
