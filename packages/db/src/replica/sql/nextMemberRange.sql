select max(seq) as high from (
  select seq from replicaBuildMembers where seq > :after order by seq limit :limit)
