delete from pdfFile where sourceID in (select sourceID from pdfSource where usedMs < :before)
