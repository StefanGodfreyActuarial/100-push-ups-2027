-- Run once, at the moment the new app replaces the old one on the live site.
-- Takes a final copy, then freezes it so the old data can never overwrite the new.
select habits.copy_from_pushups();
update habits.settings set live = true;
select live, (select count(*) from habits.logs) as days from habits.settings;
