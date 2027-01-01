# 100 Push-Ups 2027

Log 100 push-ups a day for a year. Friends follow along with an invite link, react, comment, and roast you on the days you miss.

Without setup it works as a private tracker on one phone. The setup below switches on friends mode.

## Switch on friends mode (about 10 minutes, free)

Comments need somewhere online to live. This uses [Supabase](https://supabase.com), on its free plan.

1. Sign up at supabase.com and create a new project. Any name; pick a London or EU region.
2. Open **SQL Editor**, paste in everything from `setup.sql`, and press **Run**.
3. The result shows your **owner key** and an **invite code**. Save the owner key in your password manager. Never put it in this repo.
4. In the project's **API keys** settings, copy the **publishable** key (`sb_publishable_...`). Also copy the project URL (`https://something.supabase.co`).
5. In this repo, edit `config.js` and paste in the URL and the publishable key. These two are safe to be public. The *secret* key is not, so never use that one.
6. Wait a minute for GitHub Pages to update, open the site, and sign in under "I'm Stefan" with the owner key.
7. Press **Share invite link** and send it to your friends.

## On an iPhone

Open the site in Safari, then Share > Add to Home Screen. The Home Screen app starts signed out, so paste the owner key (or, for friends, the invite link) once more there.

## Good to know

- Friends need no account. They type a name the first time they comment.
- You can delete any comment. Friends can delete their own.
- If the invite link gets out, press **Replace invite link**. The old one stops working.
- There are no push notifications. New comments show in a bar at the top when you open the app.
- Supabase pauses free projects after about a week with very little activity, and emails you first. Daily use should prevent it. If it happens, press Resume in the Supabase dashboard; nothing is lost.
- Lost your owner key? Run `setup.sql` again. It keeps your data and shows the key.
