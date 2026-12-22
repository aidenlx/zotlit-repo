select cast(data as blob) as data from pdfTextPart where textID = :textID order by part
