-- Allow private owner exports in both CSV and XLSX formats.
update storage.buckets
set allowed_mime_types = array[
  'text/csv',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
]
where id = 'exports';
