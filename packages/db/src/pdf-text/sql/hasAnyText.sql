-- @scan pdfText: the first row stops the read
select exists (select 1 from pdfText) as found
