update pdfFile set matched = :matched, papers = :papers
where sourceID = :sourceID and textID = :textID and matched <= :matched
  and exists (select 1 from pdfText as t
    where t.textID = :textID and t.version = :version and t.rules = :rules)
returning itemID
