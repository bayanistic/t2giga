-- Private media storage for owner-created Telegram broadcast posts.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('broadcast-media', 'broadcast-media', false, 10485760, array['image/jpeg','image/png','image/webp'])
on conflict (id) do update
set public = false,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Owners can upload broadcast media" on storage.objects;
create policy "Owners can upload broadcast media"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'broadcast-media'
  and (storage.foldername(name))[1] = auth.uid()::text
  and exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'owner')
);

drop policy if exists "Owners can delete broadcast media" on storage.objects;
create policy "Owners can delete broadcast media"
on storage.objects for delete to authenticated
using (
  bucket_id = 'broadcast-media'
  and (storage.foldername(name))[1] = auth.uid()::text
  and exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'owner')
);
