insert into pdfText (md5, version, pageCount, textPages, rules)
values (:md5, :version, :pageCount, :textPages, 0)
on conflict (md5) do update set version = excluded.version, pageCount = excluded.pageCount,
  textPages = excluded.textPages, rules = 0
returning textID
