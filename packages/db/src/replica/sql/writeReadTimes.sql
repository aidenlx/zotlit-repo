insert into replicaSyncReadTimes (key, lastRead)
select value ->> 0, value ->> 1 from json_each(:rows) where coalesce(value ->> 1, 0) != 0
on conflict (key) do update set lastRead = excluded.lastRead where lastRead is not excluded.lastRead
returning key
