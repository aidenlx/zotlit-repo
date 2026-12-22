insert into itemIndex (rowid, title, shortTitle, creators, venue, year)
select itemID, title, shortTitle, creators, venue, year from replicaBuildSearch
where itemID > :after and itemID <= :high
order by itemID
