select j.key as position from json_each(:holders) as j
cross join cloudPdfHolder as h on h.libraryType = j.value ->> '$.library.type'
  and h.libraryID = j.value ->> '$.library.id' and h.key = j.value ->> '$.key'
where h.md5 = j.value ->> '$.md5'
