select textID, part, cast(data as blob) as data from pdfTextPart
where (textID, part) in (select value ->> 0, value ->> 1 from json_each(:parts))
