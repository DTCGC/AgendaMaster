# Deployment Guide — AgendaMaster

AgendaMaster is deployed for high availability on a **DigitalOcean Droplet**, using **GitHub
Actions** for automated "push-to-deploy" updates.

> [!NOTE]
> The CI/CD pipeline contract (what gets built, what gets copied, how the database is synced)
> is owned by [`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml) and summarized
> for contributors in [`AGENTS.md`](../AGENTS.md). This guide covers one-time provisioning and
> operations; if the two ever disagree, the workflow file is the source of truth.

---

## 1. Initial Server Provisioning

Select a **Basic Droplet** with **Ubuntu 22.04 LTS** (1 GB RAM / 1 CPU).

### SSH access

Generate a dedicated deploy keypair on your own machine (do **not** commit private keys to the
repository):

```bash
ssh-keygen -t ed25519 -C "agendamaster-deploy" -f ./agendamaster_deploy
```

- Add the **public** key (`agendamaster_deploy.pub`) to the Droplet's `authorized_keys` during
  creation (or via `ssh-copy-id`).
- Keep the **private** key (`agendamaster_deploy`) off the repo; you'll paste its contents into
  the `SSH_PRIVATE_KEY` GitHub secret (see §3).

### Run these commands once on your Droplet

```bash
# 1. Update and install Node.js (via NVM)
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.39.7/install.sh | bash
source ~/.bashrc
nvm install 24

# 2. Install PM2 and Git
npm install -g pm2
sudo apt update && sudo apt install -y git nginx

# 3. Prepare Application Directories
sudo mkdir -p /var/www/agendamaster /var/www/data
sudo chown -R $USER:$USER /var/www/agendamaster /var/www/data

# 4. Clone and Setup Environment
cd /var/www/agendamaster
git clone https://github.com/DTCGC/AgendaMaster.git .
cp .env.example .env   # Then `nano .env` and set production values

# 5. Build Application
npm install
npx prisma generate
npm run build
```

---

## 2. Production Database Strategy

To prevent data loss during code updates, we use a persistent SQLite directory **outside** the
application folder:

- Set production `.env` to: `DATABASE_URL="file:/var/www/data/prod.db"`
- Because the database lives outside `/var/www/agendamaster`, it survives every deploy.
- The schema is synced with `prisma db push` (not migrations) — see §3. Keep schema changes
  **non-destructive**, or you risk wiping live club data.

---

## 3. CI/CD with GitHub Actions

Pushing to the `main` branch triggers
[`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml). The pipeline builds on
GitHub's runner and rsyncs only the built artifacts (`​.next`, `public`, `node_modules`,
`package.json`, `ecosystem.config.js`, `prisma`) to the server, then runs `prisma db push` +
the seed script and reloads PM2.

### Required repository secrets

| Secret | Value |
|--------|-------|
| `DROPLET_IP` | Your Droplet's public IP address |
| `DROPLET_USER` | `root` (or your chosen username) |
| `SSH_PRIVATE_KEY` | Contents of the **private** deploy key you generated in §1 |
| `ACTIONS_ENCRYPTION_KEY` | Output of `openssl rand -base64 32`. The build uses it as `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`, and the deploy fails if it is missing |

> [!IMPORTANT]
> **Environment variables:** if you add a new variable to `.env`, you MUST SSH into the Droplet
> and add it to `/var/www/agendamaster/.env` *before* pushing, or the production PM2 instance
> will crash on reload.

---

## 4. Process Management (PM2)

Production is managed by PM2 via [`ecosystem.config.js`](../ecosystem.config.js). To start it
for the first time:

```bash
pm2 start ecosystem.config.js
pm2 save
pm2 startup
```

The ecosystem file pins `TZ=America/Vancouver`. Meeting dates are built in server-local time
(Fridays at 6:45 PM) and the crontab entries below are written in Pacific time, so the process
must run on Pacific time whatever the Droplet's own timezone is. The deploy reloads PM2 with
`--update-env` so changes to that `env` block take effect.

### Logs

Server-side output (every `console.log`/`console.error`, so every agenda-pipeline, Gmail and
Sheets error) is in the app's PM2 logs, one timestamped line at a time:

```bash
pm2 logs AgendaMaster --lines 200       # or: /root/.pm2/logs/AgendaMaster-{out,error}.log
```

PM2 runs Next's own entry point (`node_modules/next/dist/bin/next start`), not `npm run start`.
Through npm, PM2 only sees npm, and next-server's output landed in PM2's daemon log
(`/root/.pm2/pm2.log`) instead; output from before October 2026 is still there.

A deploy's `pm2 reload` does **not** pick up a changed `script` in the ecosystem file. After
changing it, recreate the process once (a few seconds of downtime):

```bash
pm2 delete AgendaMaster && pm2 start ecosystem.config.js && pm2 save
```

---

## 5. Nginx Reverse Proxy (optional, for IP-only access)

To serve the app on `http://<IP_ADDRESS>` directly:

```bash
sudo nano /etc/nginx/sites-available/default
```

Change the `location /` block:

```nginx
location / {
    proxy_pass http://localhost:3000;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection 'upgrade';
    proxy_set_header Host $host;
    proxy_cache_bypass $http_upgrade;
}
```

Then run: `sudo systemctl restart nginx`

---

## 6. Automated Meeting Archival

Meetings are automatically moved from `SCHEDULED` to `ARCHIVED` status once their start time
(6:45 PM) has passed by 2 hours 15 minutes — i.e. at **9:00 PM Pacific Time** on meeting night.
This keeps the dashboard current.

To automate this on the Droplet, set up a system cron job:

1. Generate a secure secret and add it to `.env` as `CRON_SECRET`.
2. Create `/usr/local/bin/agenda-archive.sh` (`chmod 700`). It reads the secret from `.env`, so
   the secret never appears in the crontab, and passes it to curl on stdin, so it never appears in
   the process list:
   ```sh
   #!/bin/sh
   set -a
   . /var/www/agendamaster/.env
   set +a
   printf 'header = "Authorization: Bearer %s"\n' "$CRON_SECRET" | curl -fsS --config - -X POST http://localhost:3000/api/cron/archive
   ```
3. Run `crontab -e` and add the following entry (runs at 9:00 PM every Friday):
   ```
   0 21 * * 5 /usr/local/bin/agenda-archive.sh
   ```

> [!IMPORTANT]
> The cron scripts load `.env` with the shell, which is stricter than the app's own loader. A value
> with an unbalanced quote (e.g. `KEY=https://…"`) still loads in the app but makes every cron
> script fail. After editing `.env`, check it with
> `sh -c '. /var/www/agendamaster/.env' && echo ok`.

---

## 7. Pre-Meeting Agenda Refresh

The database is the source of truth for the agenda, but the Toastmaster owns their Google Sheet
and could bump a cell by accident. To guarantee members see the right agenda, a cron job rewrites
today's sheet from the database at **6:30 PM Pacific** — 15 minutes before the 6:45 PM start.

- It only touches meetings **today** that **already have a sheet**. It never creates a sheet or
  sends an email.
- It authenticates as the service account (`GOOGLE_SERVICE_ACCOUNT_KEY` must be set).
- Any manual edit made directly on the sheet before 6:30 PM is reverted. Make changes in the app.

Create `/usr/local/bin/agenda-refresh.sh` (`chmod 700`), the same as the archival script but
posting to the refresh route (same `CRON_SECRET`):

```sh
#!/bin/sh
set -a
. /var/www/agendamaster/.env
set +a
printf 'header = "Authorization: Bearer %s"\n' "$CRON_SECRET" | curl -sS --fail --config - -X POST http://localhost:3000/api/cron/refresh-agenda
```

Then add a second crontab entry:

```
30 18 * * 5 /usr/local/bin/agenda-refresh.sh >> /var/log/agendamaster-refresh.log 2>&1
```

Check it by running `/usr/local/bin/agenda-refresh.sh`. The response lists each meeting's result;
a `500` means at least one sheet failed.

---

## 8. Email

All email goes out through the **Gmail API**; there is no mail service, SMTP server or email DNS to
configure, and the app receives no email (the club reads `coquitlamgavel@gmail.com` directly).

- **Agenda emails** come from the Toastmaster's own Gmail, or from the club's for a member without
  Google.
- **Broadcasts and account approval/rejection emails** come from the club's Gmail, as
  `"Downtown Coquitlam Gavel Club" <coquitlamgavel@gmail.com>`. A broadcast is one email with every
  recipient in BCC, and a copy lands in the club Gmail's Sent folder.

Both club-account paths use the connection made once on the Member Management page
([Google Cloud Setup, Step 7](./GOOGLE_CLOUD_SETUP.md)). If it is revoked, sends fail with a message
asking an executive to reconnect it; an approval still goes through, and its email can be retried.

**Gmail's limits** for a personal account: 500 recipients per email and 500 emails a day
([Google's page](https://support.google.com/mail/answer/22839)). A broadcast to more than 500 people
is refused before sending. Going over the daily limit locks sending for up to 24 hours.

Outside production (`NODE_ENV` other than `production`), broadcasts and account emails are only
logged to the console and `logs/mock-emails.md`.

---

## 9. Upload Size (Broadcast Attachments)

The Mass Broadcast page uploads attachments (up to 7 MB in total, `lib/email-limits.ts`) through a
server action. nginx refuses any request body over **1 MB** by default, answering `413` before the
app sees it, so the limit has to be raised once on the Droplet:

```bash
echo 'client_max_body_size 10m;' | sudo tee /etc/nginx/conf.d/upload-size.conf
sudo nginx -t && sudo systemctl reload nginx
```

`conf.d/` is included in nginx's `http` block on Ubuntu, so this applies to every site without
touching the Certbot-managed server block. Keep it at or above `serverActions.bodySizeLimit` in
`next.config.ts` (8 MB). Without it, broadcasts still work but any upload over 1 MB fails, and the
page says the upload was refused.

---

## 10. Discord Agenda Announcements

When a Toastmaster's Step 4 sends the agenda email, the same text (the subject, the body converted
to Discord markdown, and the agenda sheet link) is posted to a Discord channel through a **channel
webhook**, pinging a members role. There is no bot and no extra process. The code is in
`lib/discord.ts`.

One-time setup (needs **Manage Webhooks** and **Manage Roles** on the server):

1. **Role**: Server Settings → Roles → create the role to ping (e.g. `Members`) and give it to the
   members.
2. **Webhook**: open the announcement channel's settings → Integrations → Webhooks → **New
   Webhook**. Name it (e.g. `AgendaMaster`), give it the club logo, and press **Copy Webhook URL**.
3. **Role ID**: User Settings → Advanced → turn on **Developer Mode**. Then Server Settings →
   Roles, right-click the role → **Copy Role ID**.
4. Add both to the Droplet's `.env` and restart:

   ```bash
   nano /var/www/agendamaster/.env
   # DISCORD_AGENDA_WEBHOOK_URL="https://discord.com/api/webhooks/…"
   # DISCORD_AGENDA_ROLE_ID="123456789012345678"
   pm2 restart AgendaMaster
   ```

Both variables are optional. Without the URL nothing is posted, and without the role ID the post
goes out without a ping. If the post appears but nobody is notified, turn on **Allow anyone to
@mention this role** on the role.

- **Only the configured role is ever pinged.** An `@everyone` or a pasted mention in the email
  shows as text.
- **Long agendas are split.** Discord caps a message at 2,000 characters, so a longer agenda goes
  out as several messages, and only the first one pings.
- **A failed post never fails the run.** The email has already gone out, so the Toastmaster sees a
  warning asking them to paste the agenda into Discord themselves. Nothing is retried.
- **The webhook URL is a secret.** Anyone who has it can post to the channel. If it leaks, delete
  the webhook in Discord and make a new one.

---

## 11. Discord Next-Meeting Roles

The next meeting's major roles are decided during the meeting before it (the agenda's "Roles For
Next Meeting" slot) and saved in **Role Management**. That save posts them to the club Discord's
`#next-meeting-roles` channel through a second webhook (a webhook serves exactly one channel):

```
# __Roles for Next Meeting 2026/10/23__
**TM:** @Ada

**Speaker 1:** @Sam
**Speaker 2:** Jane S.
**Speaker 3:**

**Backup:**

**TTM:**
**QM:**
```

The code is in `lib/next-meeting-roles.ts`.

One-time setup:

1. **Webhook**: open `#next-meeting-roles`' settings → Integrations → Webhooks → **New Webhook**,
   name it, and press **Copy Webhook URL**.
2. Add it to the Droplet's `.env` and restart:

   ```bash
   nano /var/www/agendamaster/.env
   # DISCORD_ROLES_WEBHOOK_URL="https://discord.com/api/webhooks/…"
   pm2 restart AgendaMaster
   ```

3. **Discord IDs**: on **Member Management**, each member has an *Add Discord ID* link under their
   email. To find an ID, turn on Discord's Settings → Advanced → **Developer Mode**, then
   right-click the member → **Copy User ID**. A pasted `<@…>` mention works too. Members do
   nothing themselves.

How it behaves:

- **Only the next meeting is announced**: the first scheduled meeting dated after today, club
  time. Saving roles for a meeting further ahead posts nothing.
- **One message per meeting.** The first save posts it. Every later save of that meeting edits
  the same message, whatever its date. If someone deletes the message in Discord, the next save
  posts it again.
- **Edits don't ping.** Discord sends no notification for a mention added by an edit, so a member
  swapped in after the first post sees the update but gets no ping.
- **Who is pinged**: only the members named in the post who have a Discord ID. Everyone else is
  printed by first name, with a last initial when two members share a first name. Nothing else
  (no role, no `@everyone`) can ping.
- A save with no roles at all posts nothing. Changing a meeting's Backup Speaker also updates the
  following meeting's post, because the standby is carried into one of its speaker slots.
- **A failed post never fails the save.** The roles are saved, and the admin sees a warning asking
  them to post the roles themselves.
- Without `DISCORD_ROLES_WEBHOOK_URL`, nothing is posted.

---

## Related Documentation

- [README](../README.md) — project overview, features, and local setup.
- [Google Cloud Setup Guide](./GOOGLE_CLOUD_SETUP.md) — OAuth and API configuration.
- [Original Specification](./spec-original.md) — historical project brief.
</content>
</invoke>
