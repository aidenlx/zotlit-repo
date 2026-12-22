insert into replicaSyncAccount (account, userID, username) values (1, :userID, :username)
on conflict (account) do update set userID = excluded.userID, username = excluded.username
