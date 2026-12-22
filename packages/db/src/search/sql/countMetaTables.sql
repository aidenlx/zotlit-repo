select count(*) as count from sqlite_master
where type = 'table' and name in ('unitIndexMeta', 'itemIndexMeta')
