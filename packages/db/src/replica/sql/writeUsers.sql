insert into users (userID, name) select value ->> 0, value ->> 1 from json_each(:rows) where true
on conflict (userID) do update set name = excluded.name
