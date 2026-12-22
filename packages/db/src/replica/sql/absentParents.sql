select j.value as key from json_each(:keys) as j
where not exists (select 1 from items as p where p.libraryID = :libraryID and p.key = j.value)
