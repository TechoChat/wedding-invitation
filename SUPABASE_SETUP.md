# Wedding wishes with Supabase - setup

How it works: the page calls /api/wishes (api/wishes.js on Vercel). That function talks to
your Supabase table "wishes" using a secret key kept in Vercel, never in the web page.

## 1. Create the table (2 minutes)
1. Supabase dashboard -> your project -> SQL Editor -> New query.
2. Paste everything from supabase.sql and press Run.

## 2. Get your two values
Supabase -> Project Settings -> API (or "API Keys"):
- Project URL            e.g. https://abcdxyz.supabase.co
- Secret / service_role key  (the SERVER key, NOT the anon/publishable key)
Keep the secret key private. Do not paste it into index.html or GitHub.

## 3. Add them in Vercel
Vercel project -> Settings -> Environment Variables (add for Production, Preview and Development):
- SUPABASE_URL                = your Project URL
- SUPABASE_SERVICE_ROLE_KEY   = your secret key
(If you use Vercel's Supabase integration it may already add these; check the names match.)
Then redeploy so the function picks them up.

## 4. Test
Open the site, press "Leave your wishes", send a test wish. It should appear at the top,
and in Supabase -> Table Editor -> wishes.

## Managing wishes
Table Editor -> wishes: delete a row to remove a wish from the site.

## Good to know
- Shows 4 wishes per page, newest first (PER = 4 in index.html).
- One message per visitor every 20 seconds; web links are rejected; hidden bot-trap field.
- Supabase free projects can pause after about a week with no activity. Open the Supabase
  dashboard before the wedding and restore the project if it says paused.
- The table blocks direct access from browsers (Row Level Security is on with no policies);
  only the Vercel function can read or write it.
