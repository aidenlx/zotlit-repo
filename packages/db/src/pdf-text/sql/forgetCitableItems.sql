delete from pdfCitableItem
where sourceID = :sourceID and itemID in (select value from json_each(:itemIDs))
