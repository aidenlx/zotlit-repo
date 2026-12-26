-- @scan cloudPdfHolder: each holder gets its attachment in the library again
-- @type libraryType: LibraryType
select libraryType, libraryID, key, md5 from cloudPdfHolder
