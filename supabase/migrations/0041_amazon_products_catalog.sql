-- 0041: Titan-style contribution page — product catalog columns + NONNA seed.
--
-- The daily product sync (SP-API FBA inventory + catalog images) has never
-- succeeded in production, so amazon_products sat empty: no pictures, no
-- titles, and no per-SKU ordered sales (the SKU list feeds that sync too).
-- This adds listing-detail columns and seeds the six NONNA SKUs from Titan
-- Tools data (2026-12-24) so the page lights up immediately. The app's sync
-- keeps rows fresh when it works, and never blanks a value it can't fetch.

alter table public.amazon_products
  add column if not exists price numeric(10, 2),
  add column if not exists fba_stock integer,
  add column if not exists bsr jsonb;

insert into public.amazon_products
  (organization_id, sku, asin, title, image_url, landed_cost, price, fba_stock, bsr, updated_at)
values
  (
    '5c649e35-d041-4926-a305-c2f2f45f0260', 'NNA-POT-BSK', 'B0GGL3SZK9',
    'NONNA 2.0 Glass Basket Replacement Piece with Stainless Steel Coffee Grounds Base for The Nonna 2.0 Glass Coffee Percolator (1 Unit)',
    'https://m.media-amazon.com/images/I/414EaO6UheL.jpg',
    7.50, 29.99, 50,
    '[{"title":"Espresso Machine Replacement Parts","rank":1469},{"title":"Home & Kitchen","rank":784587}]'::jsonb,
    now()
  ),
  (
    '5c649e35-d041-4926-a305-c2f2f45f0260', 'NNA-POT-002-FBA', 'B0FRYGYK43',
    'NONNA 2.0 Glass Coffee Percolator - Borosilicate Glass & Stainless Steel Retro Percolator | Eco Friendly Coffee Gift | BPA Free | Stovetop Glass Coffee Percolator (1 Unit)',
    'https://m.media-amazon.com/images/I/41WlqNfPdOL.jpg',
    24.79, 74.99, 496,
    '[{"title":"Coffee Percolators","rank":17},{"title":"Home & Kitchen","rank":59652}]'::jsonb,
    now()
  ),
  (
    '5c649e35-d041-4926-a305-c2f2f45f0260', 'NNA-POT-002-FBM', 'B0FRYGYK43',
    'NONNA 2.0 Glass Coffee Percolator - Borosilicate Glass & Stainless Steel Retro Percolator (FBM)',
    'https://m.media-amazon.com/images/I/41WlqNfPdOL.jpg',
    null, null, 0, null, now()
  ),
  (
    '5c649e35-d041-4926-a305-c2f2f45f0260', 'NNA-FLT-050', 'B0H7Z8TGSC',
    'NONNA 2.0 Paper Coffee Filters - Disposable Coffee Filters for NONNA 2.0 Glass Coffee Percolator | Helps Reduce Coffee Grounds & Sediment | Easy Cleanup (50 Count)',
    'https://m.media-amazon.com/images/I/41zcYIAWKaL.jpg',
    3.00, 19.99, 197,
    '[{"title":"Disposable Coffee Filters","rank":1001},{"title":"Home & Kitchen","rank":1129713}]'::jsonb,
    now()
  ),
  (
    '5c649e35-d041-4926-a305-c2f2f45f0260', 'NNA-POT-LID-FBA', 'B0HTR1M1K7',
    'NONNA 2.0 Replacement Glass Lid for Stovetop Percolator, Heat-Resistant Borosilicate Glass Percolator Lid',
    'https://m.media-amazon.com/images/I/31ulD5J8upL.jpg',
    null, null, 0, null, now()
  ),
  (
    '5c649e35-d041-4926-a305-c2f2f45f0260', 'NNA-POT-STM', 'B0GGLZLSZB',
    'NONNA 2.0 Replacement Glass Stem, 7" Tall x 5/8" Diameter Borosilicate Percolator Tube',
    'https://m.media-amazon.com/images/I/31eWa9QqfcL.jpg',
    7.50, 29.99, 181,
    '[{"title":"Espresso Machine Replacement Parts","rank":677},{"title":"Home & Kitchen","rank":405709}]'::jsonb,
    now()
  )
on conflict (organization_id, sku) do update set
  asin = excluded.asin,
  title = excluded.title,
  image_url = excluded.image_url,
  -- keep any landed cost someone already typed in the app
  landed_cost = coalesce(public.amazon_products.landed_cost, excluded.landed_cost),
  price = excluded.price,
  fba_stock = excluded.fba_stock,
  bsr = excluded.bsr,
  updated_at = excluded.updated_at;
