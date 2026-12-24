-- @scan itemAttachments: one read gives the paper of each PDF of the whole database
select itemID, parentItemID as paperID from itemAttachments
where contentType = 'application/pdf' and parentItemID is not null
