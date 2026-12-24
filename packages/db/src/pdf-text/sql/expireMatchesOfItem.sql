update pdfFile set matched = 0
where sourceID = :sourceID and matched > 0 and (
  itemID in (select itemID from pdfCitation where sourceID = :sourceID and citedItemID = :itemID)
  or exists (select 1 from json_each(papers) where value = :itemID))
