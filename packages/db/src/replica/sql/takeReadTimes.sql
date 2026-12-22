-- @scan replicaSyncReadTimes: the read stops at the limit
delete from replicaSyncReadTimes
where key in (select key from replicaSyncReadTimes limit :limit)
returning key
