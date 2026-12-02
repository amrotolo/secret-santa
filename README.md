# Secret Santa

Draw names for a gift exchange, keep them secret, and let everyone share a wish list with the person buying for them.

Nobody needs an account or a password. Each group gets its own link, like `yoursite.com/2026-doggos`, and people add themselves.

**[Try the live demo](https://secret-santa-demo-leaningin.vercel.app)**. Changes you make there are saved only in your own browser.

| Start a group | Who are you? | Your match, revealed | Organizer settings |
|---|---|---|---|
| ![Start screen](docs/start.png) | ![Entry screen](docs/entry.png) | ![Revealed match](docs/revealed.png) | ![Settings screen](docs/settings.png) |

## Why I built it

This is the companion to my [Gift List](https://github.com/amrotolo/gift-list) app, which I built with Claude so my family could share Christmas lists without spoiling surprises. A Secret Santa has the same problem in a stricter form: one person usually has to know all the matches. Here, nobody does. The organizer presses a button, and each person finds out only their own match. It started as one exchange for my family and grew into something any group can start with a link.

## What it does

- **Many groups on one site.** Anyone can start a Secret Santa from the home page. Each one gets its own link and its own organizer passcode.
- **People add themselves.** Share the link and everyone joins with their name. The organizer can also add people, or turn joining off.
- **Up to 30 people** in each group.
- **A secret draw.** The organizer draws names with one button and is never shown the matches.
- **"Can't be matched with" rules.** Keep couples, or people who already exchange gifts, from drawing each other. Rules apply both ways.
- **No sign-in.** You pick your name and confirm it's really you. The match stays covered until you tap to reveal it, so nobody sees it over your shoulder.
- **Wish lists.** Everyone can add wishes and a note. Only their Secret Santa sees them.
- **"I've got my gift."** A switch that lets the group see how many people are ready, without saying who has whom.
- **Event details.** The exchange date, budget and a short note are shown to everyone.
- **Demo mode.** With no database connected, the app runs entirely in the visitor's browser with a sample group.

## Set up your own copy

You'll need three free accounts: [GitHub](https://github.com), [Supabase](https://supabase.com) (the database) and [Vercel](https://vercel.com) (the hosting). No coding is required. Allow about 15 minutes.

### 1. Copy this repository

Click **Fork** at the top of this page. You now have your own copy under your GitHub account.

### 2. Create the database

1. In Supabase, click **New project**. Give it any name and wait for it to finish setting up. (You can also reuse a project you already have. Everything this app creates starts with `ss_`.)
2. Open **SQL Editor** in the left menu and click **New query**.
3. Open [`supabase/schema.sql`](supabase/schema.sql) from this repository, copy everything in it, paste it into the editor and click **Run**. You should see "Success".
4. Open **Project Settings**, then **API**. You'll need two values from it in the next step:
   - the **Project URL**
   - the **anon public** key

### 3. Put it online

1. In Vercel, click **Add New**, then **Project**, and import your copy of this repository.
2. Leave the build settings alone. Under **Framework Preset**, choose **Other**.
3. Open **Environment Variables** and add these two:

   | Name | Value |
   |---|---|
   | `SUPABASE_URL` | the Project URL from Supabase |
   | `SUPABASE_ANON_KEY` | the anon public key from Supabase |

4. Click **Deploy**. Vercel gives you a link like `your-project.vercel.app`.

### 4. Start your first Secret Santa

1. Open your link. On the home page, type a name for your group, such as "2026 Doggos". The app suggests a link name, such as `2026-doggos`.
2. Choose an organizer passcode and tap **Create**.
3. In Settings, add the date, budget and any details, then tap **Save settings**.

### 5. Share the link

Send your group's link to everyone. Each person taps **Join**, types their name and adds a few wishes. If someone can't join themselves, you can add them in Settings.

### 6. Draw names

When everyone is in, open **Organizer settings**. Tap **Edit** on anyone who shouldn't be matched with someone else, then tap **Draw names** and tap again to confirm. Joining closes once names are drawn.

Everyone then opens the same link, taps their name, confirms it, and taps to reveal who they're buying for.

## Running it each year

Start a new group with a new link (for example `2027-doggos`), or open the old group's Settings, tap **Reset the draw**, update the date and the people, and draw again. Wish lists are kept for anyone who stays in the group.

## Demo mode

If `SUPABASE_URL` and `SUPABASE_ANON_KEY` aren't set, or `DEMO_MODE` is set to `1`, the app runs in demo mode: it offers a sample group with names already drawn, and visitors can also create their own groups. Every change is saved only in that visitor's browser. A "Reset" link restores the sample. The sample group's organizer passcode is `1234`.

## Try it on your own computer

You need [Node.js](https://nodejs.org) 18 or newer. In a terminal, from this folder:

```
node dev-server.js
```

Then open `http://localhost:3000`. With no environment variables set, it runs in demo mode.

## How the secret is kept, and its limits

This app is built for people who trust each other, like a family or a group of friends. It keeps matches secret from honest mistakes and casual glances. It does not stop someone who decides to peek.

- **Opening a name is on the honor system.** Anyone with the link can tap any name. Before a page opens, the app asks "Are you Alex?" and warns that opening someone else's page spoils a surprise. There is no PIN or password.
- **Nobody is shown the full list of matches.** The draw happens inside the database, and a match is only ever sent one person at a time, when that person's page is opened. The organizer's settings never show who has whom.
- **The organizer passcode is protected.** It is stored hashed, and five wrong tries locks it for 15 minutes. Only the organizer can remove people, change the rules or redraw.
- **Anyone with a group's link can join it** until names are drawn, unless the organizer turns joining off.
- **Anyone who finds your site can start a group.** Groups are separate from each other, and the site holds up to 500.
- **Wish lists follow the same rule as matches.** A wish list is sent only to its owner's page and to their Secret Santa's page.
- **No personal data is required.** The app stores first names and wishes. It never asks for an email address or phone number.

If you need matches to be truly private from each other, this isn't the right tool: use one that sends each person a private link or asks them to sign in.

## How it's built

There is no build step and no framework. That keeps it easy to read and easy to host.

```
index.html          the page
styles.css          the look (shared with Gift List)
app.js              all the screens, plus the demo and live data stores
api/config.js       tells the page whether to run in demo or live mode
supabase/schema.sql the database tables and the functions that guard them
vercel.json         sends every group link (like /2026-doggos) to the app
dev-server.js       a tiny local server for trying it on your computer
```

## Ideas for later

- A reminder a few days before the exchange
- Let people mark a wish as "bought" so their Santa can keep track
- An optional reveal of every match after the exchange date

## License

MIT. See [LICENSE](LICENSE).
