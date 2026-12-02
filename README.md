# Secret Santa

Draw names for a gift exchange, keep them secret, and let everyone share a wish list with the person buying for them.

Nobody needs an account. You share one link, and each person sets a PIN.

**[Try the live demo](https://secret-santa-demo-leaningin.vercel.app)**. Changes you make there are saved only in your own browser.

| Who are you? | Your match, hidden | Your match, revealed | Organizer settings |
|---|---|---|---|
| ![Entry screen](docs/entry.png) | ![Hidden match](docs/hidden.png) | ![Revealed match](docs/revealed.png) | ![Settings screen](docs/settings.png) |

## Why I built it

This is the companion to my [Gift List](https://github.com/amrotolo/gift-list) app, which I built with Claude so my family could share Christmas lists without spoiling surprises. A Secret Santa has the same problem in a stricter form: one person usually has to know all the matches. Here, nobody does. The organizer presses a button, and each person finds out only their own match.

## What it does

- **Up to 30 people** in one exchange.
- **A secret draw.** The organizer draws names with one button and is never shown the matches.
- **"Can't be matched with" rules.** Keep couples, or people who already exchange gifts, from drawing each other. Rules apply both ways.
- **A PIN per person.** You pick your name, set a PIN, and only then see who you're buying for. The match stays covered until you tap to reveal it.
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

### 4. Set up your exchange

1. Open your link and tap **Organizer settings (passcode)**.
2. **Create the organizer passcode straight away.** Whoever opens Settings first gets to set it, so do this before you share the link.
3. Fill in the name of your exchange, the date and the budget.
4. Add each person. Tap **Edit** on anyone who shouldn't be matched with someone else and pick who.
5. Tap **Draw names**, then tap again to confirm.

### 5. Share the link

Send the link to everyone. Each person picks their name, creates a PIN, and taps to reveal who they're buying for. They can add their own wishes at any time, before or after the draw.

## Running it each year

Open Settings, tap **Reset the draw**, update the date and the people, and draw again. Wish lists and PINs are kept for anyone who stays in the group.

## Demo mode

If `SUPABASE_URL` and `SUPABASE_ANON_KEY` aren't set, or `DEMO_MODE` is set to `1`, the app runs in demo mode: it loads a sample group with names already drawn, and every change is saved only in that visitor's browser. A "Reset" link restores the sample. The demo organizer passcode is `1234`.

## Try it on your own computer

You need [Node.js](https://nodejs.org) 18 or newer. In a terminal, from this folder:

```
node dev-server.js
```

Then open `http://localhost:3000`. With no environment variables set, it runs in demo mode.

## How the secret is kept, and its limits

- **Matches never leave the database without the right PIN.** The list of who has whom is not sent to anyone's browser. A person's match is returned only after their own PIN checks out.
- **The organizer isn't shown the matches.** The draw happens inside the database. Whoever owns the database could still look there directly, so the organizer has to be trusted not to.
- **Claiming a name is on the honor system until a PIN exists.** The first person to pick a name sets its PIN. If someone claims the wrong name, the organizer can reset that PIN in Settings. For a group of strangers, ask everyone to set their PIN at the same time.
- **Codes are protected.** PINs and the passcode are stored hashed, and five wrong tries locks that code for 15 minutes.
- **Wish lists are private to your Secret Santa.** Nobody else can read them.
- **No personal data is required.** The app stores first names, wishes and hashed PINs. It never asks for an email address or phone number.

## How it's built

There is no build step and no framework. That keeps it easy to read and easy to host.

```
index.html          the page
styles.css          the look (shared with Gift List)
app.js              all the screens, plus the demo and live data stores
api/config.js       tells the page whether to run in demo or live mode
supabase/schema.sql the database tables and the functions that guard them
dev-server.js       a tiny local server for trying it on your computer
```

## Ideas for later

- More than one exchange per site
- A reminder a few days before the exchange
- Let people mark a wish as "bought" so their Santa can keep track
- An optional reveal of every match after the exchange date

## License

MIT. See [LICENSE](LICENSE).
