-- @type libraryType: LibraryType
select libraryType, remoteID, targetVersion, targetNotesAccess
from replicaSyncLibraries where state = 'complete'
