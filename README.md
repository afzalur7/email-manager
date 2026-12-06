# Email Manager

Bulk email for **candidates, contacts and school contacts**, sent from your
own inboxes. Pick several sender inboxes and the emails take turns between
them, with a random pause between every email.

It is a local app: a small Node.js server with a web page, on your own
computer, backed by PostgreSQL. No mailing service sits between you and the
people you write to — the mail goes out from the Gmail, Outlook / Microsoft 365
or SMTP inboxes you sign in with, and the app keeps its own records.

- Open the app at <http://localhost:4310> after `npm start`.
- It is a standalone app, tied to no other system. It keeps its own data in
  the database `email_manager`, and **reads** the people from a separate local
  database (tables `candidates`, `contacts`, `schools`).

| Layer | Built with |
|---|---|
| Server | Node.js 20, Express, PostgreSQL |
| Mail | Gmail API, Microsoft Graph, SMTP (nodemailer) |
| Web interface | React 18, Vite, Tailwind CSS, Quill |
| Tests | `node --test`: unit tests, and end-to-end tests against a throwaway database |

## What it does

- **Many inboxes, taking turns.** Email 1 from inbox 1, email 2 from inbox 2,
  and so on, then back to inbox 1. The order you pick them in is the rotation.
  One inbox never sends twice in a row while another one is free.
- **A random pause after every email.** 30 to 60 seconds by default, never
  under 5. Only the pause sets the pace, so a campaign looks like a person
  writing, not a machine.
- **A daily limit for each inbox.** 150 by default. An inbox that reaches its
  limit drops out until midnight and the others take its share.
- **Nothing is lost.** If the internet connection drops, the campaign waits
  and carries on by itself when it is back. If the app is closed, the campaign
  resumes where it stopped. Failed emails can be sent again with one button.
- **Bad addresses look after themselves.** An address that does not exist, or
  whose server refuses the mail as spam, goes on the blocked list and is left
  out of later campaigns. Bounce notices are read from the inboxes every
  10 minutes, so refusals that arrive after sending are caught too.
- **Open and click tracking**, with a report per email and a CSV export, plus
  a "Bought" mark you set by hand.
- **Statistics.** Any selection of campaigns — a period, a group, a template —
  combined by campaign, group, mailing round, template, first time or again,
  day, weekday, hour, state or country, and role.
- **Templates and merge tags.** `{{contact.first_name}}` and the like are
  filled in for each person. The editor's formatting is turned into inline
  styles, so the email looks the same in every mail program.
- **Local and locked down.** No login screen, because it answers only to a
  browser on the same computer. Inbox credentials are encrypted before they
  are stored, and the people database can only be read.

## Requirements

- **Node.js 20.6 or newer.**
- **PostgreSQL 13 or newer.** The app's own database is created on first
  start, so the role it connects with must be allowed to create a database.
  On the same machine it connects through the local socket as your
  operating-system user, with no password; anywhere else, with `PGHOST`,
  `PGUSER` and `PGPASSWORD`.
- **Linux.** The app is written and run on Linux. The background service
  described under [Keep it running](#keep-it-running) is a systemd one.
- **A public address for tracking**, optional: a domain name you can manage
  at Cloudflare, if you follow the steps given here. Without it, emails go out
  unchanged and nothing is counted; see [Open and click tracking](#open-and-click-tracking).

## Install

### 1. Get the code and build the web interface

```bash
git clone https://github.com/afzalur7/email-manager.git
cd email-manager
npm install
npm run build          # the web interface, into dist/
```

### 2. Settings

```bash
cp .env.example .env
```

Edit `.env`. Every setting is described under [Settings in `.env`](#settings-in-env);
for a first start the ones that matter are where PostgreSQL is (`PGHOST`,
`PGUSER`, …) and the name of the people database (`PEOPLE_DB`).

Keep `.env` private: it holds the Google and Microsoft app secrets. It is in
`.gitignore` on purpose.

### 3. The people database

The app reads people from a PostgreSQL database with the tables `candidates`,
`contacts` and `schools` — see [The people database](#the-people-database).
It may be missing or empty at first: the app still starts, and the People
page then says that it cannot be reached.

### 4. Start

```bash
npm start
```

Open the address it prints. To sign inboxes in with Google or Microsoft, their
sign-in apps have to be registered once first; see [The inboxes](#the-inboxes).

## Start and stop

```bash
npm start              # prints the address; Ctrl+C stops it
```

A campaign is sent by this process, so leave it running until the campaign is
finished. If it does get closed, the campaign carries on from where it stopped
the next time the app is started. For running it in the background, see
[Keep it running](#keep-it-running).

## Sending a campaign

1. **People.** Search and filter candidates, contacts or schools, and tick who
   to email. "Select all N matching" takes a whole search result at once.
   Schools have no address of their own, so picking a school emails the
   contacts at that school.
2. **Compose email.**
   - *Who receives it* shows the real count after anyone unreadable, already
     emailed or blocked is left out.
   - *Which inboxes send it*: pick one inbox or several. The order you pick them
     in is the rotation: email 1 from inbox 1, email 2 from inbox 2, and so on,
     then back to inbox 1.
   - *The email*: start from a template or write your own. Tags such as
     `{{contact.first_name}}` are filled in for each person. Preview shows the
     real email for the first recipient; "Send a test email" sends it to an
     address you choose.
   - *Pause between emails*: the range the wait is chosen from. The default is
     30 to 60 seconds.
   - *Campaign name and group*: a name for the campaign, and a **group** — a
     short name for the people it goes to, such as "Pages 1–3". The Statistics
     page combines campaigns by it.
3. **Start campaign.** You get a summary to confirm first.

## What you should know about sending

- **One email at a time.** After every email the app waits a random time inside
  the range you set before the next one, whichever inbox it goes from. The pause
  is never shorter than 5 seconds.
- **How long it takes.** Only the pause sets the pace, not the number of
  inboxes. 1,000 emails at 30–60 seconds take about 12.5 hours (between 8 and 17);
  with 5 inboxes each one sends about 200.
- **Daily limit.** Each inbox has a limit per day (150 by default; change
  it on the Senders page). An inbox that reaches its limit drops out until
  midnight and the others take its share. If every inbox is at its limit, the
  campaign waits and carries on after midnight. Limits reset at midnight local
  time.
- **An inbox that stops working** (sign-in rejected, password changed) is marked
  "Needs attention" and left out. The email it could not send goes out from the
  next inbox instead.
- **Several campaigns.** Campaigns send one after another, in the order started.
  A campaign that has to wait (for a limit, or because none of its inboxes can
  send) does not hold up the others.
- **If the internet connection drops, nothing fails.** Wi-Fi off, router
  restarted, line down: the campaign shows **Waiting for internet**, keeps its
  place, and carries on by itself once the connection is back, however long
  that takes. Only the email at the head of the queue is tried again (about
  every 45 seconds); no email is marked failed or uses up its retries while it
  waits. The same holds when a sign-in cannot be reached. A send that went out
  and got no answer is different — it may have arrived — so that one keeps its
  three tries.
- **Failed emails can be sent again.** When a campaign has finished, or is
  paused, with failures, its page has a **Retry N failed** button. It puts
  exactly those emails back in the queue and the campaign carries on.
- **Bad addresses.** An address a mail server rejects is failed once and put on
  the Blocked addresses list, so later campaigns leave it out. Addresses whose
  domain has no mail server are skipped before sending (can be switched off).
- **Spam/policy blocks are for good.** When a receiving server refuses the mail
  as spam ("552 5.2.0 Prohibited by policy" and the like), the email fails once —
  never retried from the other inboxes — and the address goes on the blocked
  list as **Blocked as spam**. That kind, and anything blocked by hand, is left
  out of new campaigns even with the "Leave out blocked addresses" toggle off,
  and the send engine refuses to write to it no matter what a campaign already
  holds. Only a plain "address does not exist" can be overridden with the toggle.
- **Bounces are watched.** The app reads each sign-in inbox for bounce notices
  ("Message blocked", "Undeliverable") every 10 minutes and puts the refused
  address on the blocked list itself, with the reason the server gave. Inboxes
  signed in before this existed are skipped until they are signed in once more.
  Addresses can also be blocked by hand: the box on the Blocked addresses page,
  or the small **Block** action on any email row of a campaign report.
- **Pause, resume, cancel.** Any time, on the campaign page. The page shows each
  email, which inbox sent it, and what happened; "Export CSV" saves the report.

## How sending works

One engine sends for the whole app, one email at a time. Each tick sends at
most one email:

1. Take the running campaigns in the order they were started, and use the
   first one that can send right now. One that has to wait — for a limit, a
   retry or the connection — steps aside.
2. Take its next recipient whose retry time has come. An address that was
   blocked for good — its server refused the mail as spam, or it was blocked
   by hand — is marked as skipped rather than sent to, whatever the campaign
   holds.
3. Make sure at least one of the campaign's inboxes can send.
4. Wait out the random pause that follows every email, whoever sent it.
5. Skip the address if its domain has no mail server (when that check is on).
6. Send it from the next inbox in the rotation.

Every step is recorded in the database before the next one, so a campaign
survives a restart exactly where it stopped.

When a send goes wrong, the provider's answer is read for what it means, and
the engine acts on that:

| What went wrong | What the engine does |
|---|---|
| The inbox's sign-in was rejected | The inbox is marked "Needs attention" and left out; the email goes out from the next inbox |
| The provider says the mailbox has nothing left today | The inbox drops out until midnight; the others take its share |
| Rate-limited, or temporarily blocked | That inbox is skipped for a while; the others carry on |
| The address does not accept mail | Failed once, never retried; the address goes on the blocked list |
| Their server refuses the mail as spam or by policy | Failed once; the address is blocked for good |
| The provider refused this email for good (content or policy) | Not retried; the address is not blamed |
| This computer cannot reach the mail service | Nothing was sent and nothing fails: the campaign waits and tries the same email again when the connection is back |
| Server trouble, or a send that went out and got no answer | Retried with backoff, three tries in all |

Where the wording is ambiguous, a failure is treated as the sender's problem,
never as the recipient's: wrongly blaming an address would put a good contact
on the blocked list for good.

## Before the first campaign

On the **Senders** page:

- **Check all** asks every inbox to prove it can sign in, without sending
  anything.
- Set the **name shown to recipients** and the **daily limit** for each inbox.
- **Test** sends a short email from an inbox to an address you choose.

### The inboxes

Every inbox is added to this app itself. **Add inbox** offers three ways:

- **Sign in with Microsoft** — for Outlook, Microsoft 365 and school (A1)
  accounts. You sign in to the inbox on Microsoft's own page; no password is
  stored. Ready as it is.
- **Sign in with Google** — for Gmail and Google Workspace, the same way.
  Google needs a one-time registration first: the dialog shows the address to
  add (`http://localhost:4310/connect/google/callback`) and where to add it
  (Google Cloud Console → APIs & services → Credentials → the OAuth client
  made for Email Manager → Authorized redirect URIs). New addresses take
  effect within a few minutes. On Google's permissions page, keep "Send email
  on your behalf" switched on: a sign-in without it is refused on the spot,
  because such an inbox cannot send.
- **Username and app password** — any mail provider over SMTP. The username is
  filled in with the email address, which is what Gmail and Outlook expect.
  Gmail needs an app password (2-Step Verification on, then
  `myaccount.google.com/apppasswords`), not the account password. Microsoft 365
  and school tenants usually block this kind of sign-in — use the Microsoft
  sign-in above for those.

Both sign-ins need their own app registration — a client id and secret for
Google, and for Microsoft — which go in `.env`. The app asks for no more than
sending from the inbox, knowing its address, and reading bounce notices from
it.

Adding an address that is already in the list updates that inbox, so a wrong
password can simply be typed again.

**Remove** works on every inbox, and **Remove all** clears the lot in one go.
A removed inbox is gone for good; to use it again, add it once more.

## Open and click tracking

Every email of a campaign started while `TRACKING_ORIGIN` is set carries two
invisible additions: a one-pixel image that tells us the mail was opened when
the reader's program loads it, and page links routed through this app so a
click is counted on the way to the real page (`mailto:`, `tel:` and
within-page anchors are never touched). Each email carries its recipient's own
unguessable token, so nobody's address counts for anyone else's.

The campaign report then shows **Opened** and **Clicked** cards, the times on
each email row, and all of it in the CSV export. A campaign's report also
carries a **Bought** mark you set by hand on a recipient — the one thing the
app cannot see for itself.

### What a public address gives you

The counting image and the links are fetched by the reader's mail program or
browser, wherever in the world that person is. They can only work if they
point at an address the whole internet can reach. A local address
(`localhost`, `127.0.0.1`) would put dead links into people's email, so the
app refuses it: while no public address is set, emails go out exactly as
written and nothing is counted.

With one, every campaign started from then on tells you:

- **Who opened and who clicked**, on each email row: when, how many times, and
  which link was followed.
- **Which emails work better.** Open and click rates on the Statistics page
  let you compare templates, groups, times of day and mailings.
- **Nothing else is opened.** Only the two counting paths answer to the public
  address. The app itself — which holds your mailboxes — still answers only
  to a browser on your own computer.

It costs two things, so choose with them in mind:

- **Links depend on your computer.** The links in tracked emails lead through
  it. While it is off, they stop working until it is back. Without tracking,
  links go straight to their pages and always work.
- **The links show your address.** In a tracked email a link reads
  `https://email.example.com/c/…` rather than the page it leads to. So the
  address should be a name you are glad to have in your mail.

### Setting up a public address

The address has to lead from the internet to the app on your computer. A
**tunnel** does that without a port on your router and without a public IP
address: a small program on your computer keeps a connection open to
Cloudflare, and Cloudflare sends the requests for your address through it.
The steps below use Cloudflare Tunnel, which is free for this. Any tunnel or
reverse proxy you already use works as well; what matters is that
`TRACKING_ORIGIN` is the public address that reaches the app.

You need a domain name whose DNS is managed at Cloudflare (the free plan is
enough), and a name under it for the app — here `email.example.com`.

1. **Install `cloudflared`.** On Linux (x86_64):

   ```bash
   wget https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 -O /tmp/cloudflared
   sudo install /tmp/cloudflared /usr/local/bin/cloudflared && rm /tmp/cloudflared
   ```

   For other systems, see [Cloudflare's install instructions][cloudflared-install].

2. **Sign in once** and pick the domain. This opens a browser window.

   ```bash
   cloudflared tunnel login
   ```

3. **Create the tunnel.** It prints a tunnel id and writes the key file
   `~/.cloudflared/<tunnel id>.json`.

   ```bash
   cloudflared tunnel create email-manager
   ```

4. **Write the tunnel's rules** to `~/.cloudflared/email-manager.yml`. A
   ready-made file is in
   [`deploy/cloudflared-email-manager.yml`](deploy/cloudflared-email-manager.yml):
   put in your tunnel id, your home folder and your address. It leads only
   the two counting paths to the app and refuses everything else. Check it
   without running anything:

   ```bash
   cloudflared tunnel --config ~/.cloudflared/email-manager.yml ingress validate
   cloudflared tunnel --config ~/.cloudflared/email-manager.yml ingress rule https://email.example.com/t/check.gif
   ```

   The first must say `OK`; the second must say that the address matched the
   rule whose service is `http://localhost:4310`.

5. **Point the name at the tunnel.** This creates the DNS record.

   ```bash
   cloudflared tunnel route dns email-manager email.example.com
   ```

6. **Tell the app.** In `.env`:

   ```
   TRACKING_ORIGIN=https://email.example.com
   ```

   Restart the app after changing it.

7. **Run the tunnel.**

   ```bash
   cloudflared tunnel --config ~/.cloudflared/email-manager.yml run
   ```

   To have it start with the computer, use
   [`deploy/cloudflared-email-manager.service`](deploy/cloudflared-email-manager.service)
   in the same way as [the app's service file](#keep-it-running).

8. **Check it**, in a browser on any device:

   - `https://email.example.com/t/check.gif` shows a blank page. That is the
     counting image, served by the app: the address reaches it.
   - `https://email.example.com/`, and anything else on the address, is
     refused. The app refuses it by itself too, so a tunnel that forwards the
     whole address is just as safe.

From then on, every campaign started carries the counting image and links,
and its report gains the Opened and Clicked cards.

If the tunnel keeps reconnecting on a network whose IPv6 is unreliable, add
`edge-ip-version: "4"` to the tunnel file, to connect over IPv4 only.

- **How exact it is.** Clicks are exact. Opens are approximate: a reader whose
  mail program blocks images is not counted, and Apple Mail (and some others)
  load images in advance, which can count an open that never happened. Gmail
  loads images through its own computers. Treat opens as a signal, not a count.
- **When it works**: while this computer is on. If it is off, links in
  already-sent emails stop working until it is back.
- Campaigns started before the address was set were not tracked — their
  reports say so.

[cloudflared-install]: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/

## Statistics

The **Statistics** page combines campaigns. At the top are the figures for
everything in the selection — a period, a group, a template — and **Combine
by** then breaks the same selection down one way at a time:

| Combine by | What one row is |
|---|---|
| Campaign | One campaign |
| Group | Campaigns that went to the same group of people |
| Mailing round | The first mailing each group had, the second, and so on, all groups together |
| Template | The template the email started from |
| First time or again | A person's first email from this app, or a later one |
| Day, Weekday, Hour | When the email was sent, by your clock |
| Hour, their time | When it arrived, by the clock in each person's state |
| State or country | Where the people are |
| Role | What they do |

Each row shows how many campaigns and emails it holds, how many were opened
and clicked (with the rates, and a bar for comparing at a glance) and how many
bought. Click a column heading to sort; **Export CSV** saves the table for a
spreadsheet.

- **Group** is the one thing the app cannot work out for itself. Give a
  campaign its group when composing, next to it on the Campaigns page, or on
  its own page. Campaigns with the same group are combined, and their mailings
  are numbered first, second and so on. The first letters of a campaign's name
  would not do instead: names usually begin with a page number, so almost
  nothing would combine.
- **Template** is remembered from the template picked when composing, and
  stays with the email even if you then edit it (choose "My own message" to
  let go of it). Campaigns made before this was remembered were matched to a
  template whose email is exactly theirs.
- **Open and click rates** are over the emails that were counted. Emails sent
  before tracking was switched on are in the number of emails, not in the
  rates. A campaign that finished less than a day ago can still gain opens.
- **Hour, their time** goes by the clock of each person's state, for the
  United States. Emails to people whose state was not recorded are left out of
  that one view, and the page says how many.
- Only campaigns that sent email, or tried to and failed, are included. Drafts
  and campaigns that sent nothing are not.

## Security

The app holds working mailboxes and has no login screen, so it is built to be
reached from one computer only:

- **Local only.** It listens on `127.0.0.1`, and refuses any request whose host
  is not this machine — which also stops other devices, and pages that abuse
  DNS rebinding, from reaching the API. `ALLOWED_HOSTS` can list exceptions;
  add none unless you have put a login of your own in front of the app.
- **Its own page only.** Anything that changes something must come from the
  app's own page and be JSON, so another site cannot make the browser send
  mail.
- **Two public paths, nothing more.** When tracking is on, only the counting
  image and the link redirect answer to the public tracking address. They
  count, and forward; they expose nothing else.
- **Credentials encrypted.** Sign-in tokens and passwords are encrypted with
  AES-256-GCM before they are stored. The key is `data/secret.key`, made on
  first use with owner-only permissions and never written anywhere else.
- **The people database can only be read.** See [Standalone by design](#standalone-by-design).
- **One sending copy.** A second copy of the app started by mistake can be
  used to look at campaigns, but it never sends.

## Standalone by design

Nothing in this app reaches any other system:

- **Inboxes** are the ones signed in to this app (or added with a username and
  app password), through this app's own Google and Microsoft sign-in apps.
  There is no import and no sync from anywhere.
- **Templates** live in this app's own database, made, changed and removed on
  the Templates page.
- **The people database is read-only.** The app sends nothing but lookups to
  it, and every connection it opens is a read-only one, so it cannot change
  the people database. Nothing syncs that database with anything.
- **What the app sends is its own**: its own email history (the "Last emailed"
  column and the "leave out anyone emailed recently" rule) covers mail sent
  from this app only.

## The people database

The candidates, contacts and schools come from a database of your own
(`PEOPLE_DB` in `.env`, `crm_mirror` by default). It is a database in its own
right: the app reads three tables in it and writes nothing, and nothing syncs
it with any other system. Changes to the people are made in that database,
outside this app; the app picks them up on its next lookup.

- **Reading only, twice over.** Every connection the app opens to it is a
  read-only one (`default_transaction_read_only=on`), and on top of that the
  app refuses to send anything but a lookup through it. So a mistake in this
  app cannot change the people database.
- **The columns it uses** are listed in two places: `server/services/selection.js`
  (what is filled into an email for a candidate, a contact and a school) and
  `server/http/people.js` (search, filters and counts).
- **It may be missing.** The app still starts, and the People page then says
  that it cannot be reached.

## Keep it running

On Linux the app can run as a systemd *user* service that starts with the
computer and restarts itself if it ever stops. A ready-made unit is in
[`deploy/email-manager.service`](deploy/email-manager.service). Put your
folder and your `node` path into it, then:

```bash
mkdir -p ~/.config/systemd/user data
cp deploy/email-manager.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now email-manager.service
loginctl enable-linger "$USER"     # so it keeps running after you log out
```

Its output goes to `data/email-manager.log`. The tracking tunnel, if you use
one, runs as a service the same way:
[`deploy/cloudflared-email-manager.service`](deploy/cloudflared-email-manager.service).

To run the app by hand instead, stop the service first (`systemctl --user stop
email-manager`) and start `npm start`: only one copy can listen on the port,
and only one sends.

Useful commands:

```bash
systemctl --user status email-manager              # is it running?
systemctl --user restart email-manager             # after changing .env
journalctl --user -u email-manager -f              # live output (also in data/email-manager.log)
```

## Where things live

| What | Where |
|---|---|
| Configuration | `.env` (private: holds the Google and Microsoft app secrets) |
| Sign-in tokens and passwords, encrypted | database `email_manager`, tables `senders` |
| The key that encrypts them | `data/secret.key` |
| Campaigns and their reports | database `email_manager`, tables `campaigns`, `recipients` |
| Templates | database `email_manager`, table `templates` |
| Candidates, contacts, schools | the people database (`PEOPLE_DB`), read only |

Losing `data/secret.key` only means signing in to each inbox again.

The app has no login screen. It answers only to a browser on this computer.

## Settings in `.env`

| Setting | Meaning |
|---|---|
| `PORT`, `HOST` | Where the app listens. Default `127.0.0.1:4310` (this computer only). |
| `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD` | How to reach Postgres. |
| `PEOPLE_DB` | The people database: candidates, contacts, schools. Read only. Default `crm_mirror`. |
| `APP_DB` | The app's own database. Default `email_manager`, created on first start. |
| `PUBLIC_ORIGIN` | The address the app is used at in the browser. Google and Microsoft send the browser back here after a sign-in, so it must be the address registered for its sign-in apps. Default `http://localhost:4310`. |
| `TRACKING_ORIGIN` | The public address the counting image and links in sent emails point back at. Set it to a public address that leads to this computer — how to make one is under [Setting up a public address](#setting-up-a-public-address). Empty or a local address means emails go out unchanged, untracked. Separate from `PUBLIC_ORIGIN` on purpose: the sign-in return address must not change. |
| `ALLOWED_HOSTS` | Extra host names the app may answer to, separated by commas. Leave empty: the app has no login screen. |
| `BOUNCE_SCAN_MINUTES` | How often the inboxes are looked at for bounce notices. Default 10; 0 turns it off. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | This app's own Google sign-in app. |
| `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, `MICROSOFT_TENANT_ID` | The same for Microsoft. |
| `DATA_DIR` | Where `secret.key` is kept. Default: the `data/` folder of the project. |

The sign-in apps belong to this app alone: the lasting sign-ins its inboxes
received work with them and no other app. SMTP inboxes do not need them.

## What it does not do

- No SMS.
- It does not change the people database, and it does not connect to any
  other system.

## Notes on the people data

Some names in the people database the app was built for were damaged by
spreadsheet imports. The app tidies them for the greeting and on screen, and
never changes the database:

- About 4,900 candidates have a stray character after their first name
  ("HannahÂ", "AnnÂ"). Without this about one email in twenty would open with
  "Hi HannahÂ,".
- About 170 names have accented letters or quotes stored wrongly ("RenÃ©e",
  "Oâ€™Keefe", "MuÃ±oz"). They are shown as "Renée", "O’Keefe", "Muñoz".

A few names (fewer than ten) were damaged twice and cannot be repaired.

## For development

```bash
npm run dev         # server, restarting when its files change
npm run dev:web     # the web interface at :5173, with live reload
npm run build       # rebuild the web interface into dist/ after changing web/
npm run lint        # React rules check
npm test            # 53 unit tests and 46 end-to-end tests
```

The end-to-end tests read the real people database (`PEOPLE_DB`) — lookups
only, and they finish by proving that nothing but a lookup was sent to it —
and use a throwaway database, a local SMTP sink and fake Google and Microsoft
endpoints. No real mailbox is involved. They expect the people data the app
was built with, so they pass only where that database exists; where no
database of that name is reachable, they are skipped.

`node test/ui-server.mjs` starts a second copy of the app on
<http://127.0.0.1:4399> with its own throwaway database, where every email goes
to that local sink. Use it to try things out without touching real inboxes.

Layout:

```
server/            the app: sending, campaign engine, API
  migrations/      tables of the app's own database
  lib/             mail-server check, error reading, merge tags, name tidying
  mail/            SMTP, Gmail and Outlook
  services/        campaign engine, selection, bounce notices
  http/            the API
web/               the web interface
test/              unit tests, end-to-end tests, the safe trial copy
deploy/            systemd user service files, and a tunnel config for tracking
```
