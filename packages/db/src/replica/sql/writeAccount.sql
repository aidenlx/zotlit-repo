insert into settings (setting, key, value)
values ('account', 'userID', cast(:userID as integer)), ('account', 'username', cast(:username as text))
on conflict (setting, key) do update set value = excluded.value
