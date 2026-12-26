-- Customer-selected public name for winner announcements.
-- The participant roster remains private; only the winner's chosen display name
-- may be returned by a future public savings-pot results function.
alter table public.profiles
  add column if not exists public_display_name text;

alter table public.profiles
  drop constraint if exists profiles_public_display_name_length_check;

alter table public.profiles
  add constraint profiles_public_display_name_length_check
  check (
    public_display_name is null
    or char_length(btrim(public_display_name)) between 2 and 32
  );

grant update (public_display_name) on public.profiles to authenticated;
