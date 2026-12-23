-- The page search does not see a text whose pages are not all in the index of today.
update pdfFile set matched = 0
where sourceID = :sourceID and matched > 0 and (
  textID in (
    select u.textID from pageIndex as i cross join pageUnit as u on u.pageID = i.rowid
    where i.pageIndex match :match)
  or not exists (select 1 from pdfText as t
    where t.textID = pdfFile.textID and t.version = :version and t.rules = :rules))
