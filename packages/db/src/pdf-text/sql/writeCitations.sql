insert into pdfCitation (sourceID, itemID, citedItemID, via, pageIndex, start, end)
select :sourceID, f.value, c.value ->> 'citedItemID', c.value ->> 'via', c.value ->> 'pageIndex',
  c.value ->> 'start', c.value ->> 'end'
from json_each(:itemIDs) as f cross join json_each(:citations) as c
