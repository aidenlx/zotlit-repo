insert or replace into pdfCitableItem (sourceID, itemID, hash)
select :sourceID, value ->> 0, value ->> 1 from json_each(:rows)
