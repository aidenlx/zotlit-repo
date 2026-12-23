-- @scan pdfFile: a file has no pdfSource row when an earlier version of ZotLit wrote it, or when another window deleted the texts before it was written; one read gives each such source
insert or ignore into pdfSource (sourceID, usedMs) select distinct sourceID, :usedMs from pdfFile
