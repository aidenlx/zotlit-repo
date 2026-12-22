delete from replicaSyncReadTimes
where key in (select value ->> 0 from json_each(:rows) where coalesce(value ->> 1, 0) = 0)
returning key
