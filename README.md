# Daily Habits 2027

A group tracker for daily habits. Each person sets their own: hit a number (100 push-ups), hit any one of several (50 pull-ups or 100 push-ups, and a mix counts), or just tick it off (read). Friends follow with an invite link, react, comment, and roast whoever's slacking.

This `dev` branch is the multi-person version. The live site runs from `main` (push-ups only).

## Files

- `index.html`, `app.js`, `sw.js`, `config.js`: the app
- `setup.sql`: database for the push-ups version (already run)
- `habits.sql`: database for this version. Separate tables. It copies the push-ups data in and never changes the original. Safe to run again.
- `habits-golive.sql`: run once at the moment this version replaces the live one. Takes a final copy of the push-ups data.

## Going live

1. Run `habits.sql` in Supabase's SQL Editor.
2. Merge `dev` into `main`.
3. As soon as the new site shows, run `habits-golive.sql`.

The same owner key and invite link keep working. To go back, revert the merge and run `setup.sql` again: the old tables are still there, without anything logged since.

## Good to know

- **People:** the group owner adds them under People and sends each a personal sign-in link. Anyone with that link can log as them.
- **Changing a goal's number** counts from today. Past days keep their result.
- **Stopping a goal** keeps its history.
- **On an iPhone:** Safari > Share > Add to Home Screen. The Home Screen app starts signed out, so paste the sign-in link once more there.
- Never put the owner key, a sign-in link, or Supabase's secret key in this repo.
