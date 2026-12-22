insert into groups (groupID, libraryID, name, description, version)
values (:groupID, :libraryID, :name, :description, :version)
on conflict (groupID) do update set name = excluded.name, description = excluded.description, version = excluded.version
