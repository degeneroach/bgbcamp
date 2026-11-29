-- Daily Amazon financial-event aggregates (per day + per SKU) powering the
-- Contribution dashboard (CM1/2/3). Written by the server with the service
-- role; readable by admins/owners only.

create table amazon_finance_daily (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations (id) on delete cascade,
  date date not null,
  -- { totals: {...}, bySku: { "SKU": {...} } } — see src/lib/amazon-finances.ts
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  unique (organization_id, date)
);

create index amazon_finance_daily_org_date_idx
  on amazon_finance_daily (organization_id, date desc);

alter table amazon_finance_daily enable row level security;

create policy "admins can view amazon finance"
  on amazon_finance_daily for select to authenticated
  using (
    exists (
      select 1 from organization_members m
      where m.organization_id = amazon_finance_daily.organization_id
        and m.user_id = auth.uid()
        and m.role in ('owner', 'admin')
    )
  );
