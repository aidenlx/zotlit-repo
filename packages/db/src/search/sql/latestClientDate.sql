select cast(max(clientDateModified) as text) as modified from items where clientDateModified <= :present
