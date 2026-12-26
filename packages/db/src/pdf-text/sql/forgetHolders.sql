delete from cloudPdfHolder
where (libraryType, libraryID, key) in (
  select value ->> '$.library.type', value ->> '$.library.id', value ->> '$.key'
  from json_each(:pdfs))
