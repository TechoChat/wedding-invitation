-- Run this once in Supabase: SQL Editor -> New query -> paste -> Run

create table if not exists public.wishes (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (char_length(name) between 1 and 60),
  msg        text not null check (char_length(msg)  between 1 and 600),
  ip_hash    text,                                   -- hashed visitor IP, only used for the anti-spam delay
  created_at timestamptz not null default now()
);

create index if not exists wishes_created_at_idx on public.wishes (created_at desc);
create index if not exists wishes_ip_hash_idx    on public.wishes (ip_hash, created_at desc);

-- Lock the table: nobody can read or write it from the browser with the public key.
-- Only the Vercel function (using the server-side secret key) can. No policies are added on purpose.
alter table public.wishes enable row level security;
