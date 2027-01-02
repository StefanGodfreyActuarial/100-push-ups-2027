-- Run once, at the moment the new app replaces the old one on the live site.
-- Takes a final copy, then freezes it so the old data can never overwrite the new.
-- It also closes the old app's way in. A phone with the old app still open keeps what you log,
-- and the new app picks it up when it opens. The old tables are kept as they are.
begin;
select habits.copy_from_pushups();
update habits.settings set live = true;
revoke execute on function
  public.pushups_feed(text, text), public.pushups_log(text, date, int, text),
  public.pushups_comment(text, text, text, date, text), public.pushups_delete_comment(text, text, bigint),
  public.pushups_react(text, text, date, text, boolean), public.pushups_new_invite(text)
from public, anon, authenticated;
commit;
select live, (select count(*) from habits.logs) as days, (select count(*) from pushups.days where reps > 0) as days_original from habits.settings;
