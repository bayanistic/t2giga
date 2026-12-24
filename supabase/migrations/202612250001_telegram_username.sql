alter table public.profiles
  add column if not exists telegram_username text;

create index if not exists profiles_telegram_username_lower_idx
  on public.profiles (lower(telegram_username))
  where telegram_username is not null;
