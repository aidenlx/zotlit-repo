-- @scan itemAttachments: a build reads each attachment one time
insert into replicaBuildActivity
select a.parentItemID, a.lastRead * 1000 from itemAttachments as a not indexed
where a.parentItemID is not null and a.lastRead is not null and a.linkMode in (0, 1, 2, 3)
  and not exists (select 1 from deletedItems as d where d.itemID = a.itemID)
