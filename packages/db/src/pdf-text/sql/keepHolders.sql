insert or replace into cloudPdfHolder (libraryType, libraryID, key, md5)
select value ->> '$.library.type', value ->> '$.library.id', value ->> '$.key', :md5
from json_each(:pdfs)
