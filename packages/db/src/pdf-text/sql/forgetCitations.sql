delete from pdfCitation indexed by pdfCitationCiting
where sourceID = :sourceID and itemID in (select value from json_each(:itemIDs))
