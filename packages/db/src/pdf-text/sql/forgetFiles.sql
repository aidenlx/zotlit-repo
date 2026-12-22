delete from pdfFile
where source = :source and itemID in (select value from json_each(:itemIDs))
returning textID
