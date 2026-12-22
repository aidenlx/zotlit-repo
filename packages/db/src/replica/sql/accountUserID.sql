select userID from replicaSyncAccount where account = 1
union all
select value from settings where setting = 'account' and key = 'userID'
limit 1
