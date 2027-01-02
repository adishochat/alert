# alert

A small service that reads public news sources and emails you when there is an extreme security event.
It's meant to replace news push notifications. The emails are in Hebrew.

**This is not an official warning system.** Alerts can be wrong, late or missing. A post can be false, an AI can misread
it, and any part of the chain can be down. Follow the instructions of the official emergency services.

## What it does

It reads ten sources, every 15 seconds to every 2 minutes: eight public Telegram channels, a news site's feed and Google News.
A free word check picks the posts worth a closer look. Claude and Gemini each read those, and either one can raise an alert.
If neither can answer, a short list of strict Hebrew phrases decides.

The rule it follows: **a sudden event that changes the situation, and that Israel didn't plan, right now.** That is one of four:

1. armed attackers crossing the border into Israel, at it or approaching it; a suspicion is enough. In the West Bank, only when two communities or more are infiltrated within about an hour,
2. the regime or the army of Syria, Lebanon, Jordan or Egypt falling,
3. the start of a wide attack on Israel,
4. anything else extreme or massive, also of a kind that never happened before.

Israel's own strikes and operations, and the fire that answers them, single shooting, stabbing or ramming attacks, the usual rockets, warnings, arrests, drills and old news don't count.

You get at most two emails about one event: the first report and then, if it happens, either an all-clear or an official
word that it got much bigger. In the hour after an alert, a second one goes out only for a very good reason: a report that
plainly fits the rule and is clearly about another attack. For a week after an alert, another event like it, of the same kind,
in the same area and no bigger, loses 35 points of its score, so most such events send nothing. There are also caps of 5 alert emails an hour and 10 a day.
Attackers who come in on the ground send also in the middle of an operation that Israel started, and when the 10 are used up.

The full rule, and how it did on past events, is in [its design](docs/superpowers/specs/2026-12-24-engine-rule-design.md); the rest is in the
[first design](docs/superpowers/specs/2026-12-22-alert-design.md).

## What you need

**You bring your own keys and sign-ins. None come with the code. Using each source, engine and mail service within its
terms is up to you.** Read the terms: Telegram's content terms, for example, limit what may be done with its pages, and
a Claude plan's terms describe ordinary individual use.

- Linux or macOS, and Node.js 22.18 or later.
- For Claude: [Claude Code](https://code.claude.com), installed and signed in as the user that runs the service.
- For Gemini: an MCP server with an `ask_gemini` tool, reachable over HTTP. The service sends it one `tools/call` request
  with `prompt`, `system_instruction`, `model`, `temperature` and `max_output_tokens`, and no handshake before it.
- To send mail: a [Resend](https://resend.com) account with a verified sending domain and a segment (a list of contacts).

One engine is enough. To try the service without sending mail, you don't need Resend at all.

## What it costs

The service pays for nothing itself. It would cost money only if:

- Claude Code is signed in with a pay-per-use account, such as an API key;
- extra paid usage is switched on in your Claude plan;
- billing is on for the project of your Gemini key.

Look at these three once, before you start.

## Run it

```sh
npm ci
cp .env.example .env
npm start
```

As it comes, it's in `log` mode: it prints each alert's subject and sends nothing. Then:

```sh
curl -i localhost:4400/ready     # 200 once it has started
curl -i localhost:4400/health    # 200 while all is well, else 503
```

`/health` answers 503, and says why in a few fixed words, when:

- no source was read for 3 minutes, or for 4 hours no post was read within 5 minutes of its own time;
- no engine is answering;
- the last mail check failed;
- the mail service refuses an alert, or an alert or a notice to you has waited 5 minutes to go out;
- the database doesn't work.

An engine that is on gets a small test question at the start and once an hour when there is nothing else to ask it. The test
counts toward that engine's daily cap. The mail check runs at the start, once a day, and after a refused alert.

`Ctrl-C` or `SIGTERM` stops it. What it has read is kept in the database, so a restart goes on where it stopped.
Run one copy at a time for each database.

What an automatic deployment needs to know is in [docs/deploy.md](docs/deploy.md).

## Settings

Settings go in `.env`, or in the environment. Never commit `.env`.

| Setting | What it does | Default |
|---|---|---|
| `ALERT_DB` | the database file; its folder is created for you | `data/alert.db` |
| `HOST` | the address the web server listens on | `127.0.0.1` |
| `PORT` | the port the web server listens on | `4400` |
| `MAIL_MODE` | `log` prints and sends nothing; `resend` sends | `log` |
| `MAIL_FROM` | the sender that readers see, on your verified domain | |
| `OWNER_EMAIL` | where notices about problems go; it should also be in the segment | |
| `RESEND_API_KEY` | the Resend API key; it needs full access | |
| `RESEND_DOMAIN_ID` | the id of the sending domain in Resend | |
| `RESEND_SEGMENT_ID` | the id of the segment that gets the alerts | |
| `MONITOR_URL` | an address called once a minute while healthy, for an outside monitor; empty for none | |
| `CLAUDE_BIN` | the Claude Code command, as a name or an absolute path; empty turns Claude off | `claude` |
| `GEMINI_MCP_URL` | the Gemini MCP address, password included; empty turns Gemini off | |
| `PUBLIC_URL` | the sign-up page's own address, such as `https://alert.example.com`; empty for no page | |
| `REDIRECT_HOSTS` | other hosts that forward to it, with commas between them | |
| `CLIENT_IP_HEADER` | the header in which your own proxy puts the visitor's IP address | |
| `RESEND_PUBLIC_SEGMENT_ID` | the id of the segment that people join | |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET` | the keys of a [Cloudflare Turnstile](https://www.cloudflare.com/products/turnstile/) widget (free) | |
| `SIGNUP_OPEN` | `1` opens sign-up; `0` shows the page with sign-up closed | `0` |
| `ACCESSIBILITY_EMAIL` | where people can report a problem with accessibility; everyone sees it on the page. Empty shows only GitHub's issues | |

`resend` mode doesn't start without `MAIL_FROM`, `OWNER_EMAIL` and the three `RESEND_` settings.

Use an outside monitor: a server that is down can't tell you so, and neither can one whose mail doesn't go out. Take one
that waits for pings, as is common for scheduled jobs. Set it to expect a ping every minute and to alarm you after 5 minutes
without one, by something other than this service's mail, and put its ping address in `MONITOR_URL`. The pings stop while
`/health` answers 503.

To see that mail arrives, run `npm run test-alert` in `resend` mode. It sends a made-up alert, with `בדיקת מערכת` as the
quoted text, to your segment, and refuses if the segment has more than two contacts.

## The sign-up page

With `PUBLIC_URL` set, the service also serves a page, in Hebrew, where people join the list. Put a proxy with HTTPS in front of it.
Whoever signs up gets an email with a link, and is added only after pressing a button on the page it opens. Each alert has Resend's
unsubscribe link.

- `CLIENT_IP_HEADER` is only passed on to Turnstile. Set it only if a proxy you control always sets that header itself, as anyone can
  write any address in it.
- An address that is already on the list gets no email: the visitor is sent to `/already-subscribed`, which says so. So anyone who passes
  Turnstile's check can find out whether an address is on the list.
- There is no limit on sign-ups from one IP address, so many people can join from one office or phone network.
- Until it's confirmed, an address is kept in the database for up to 48 hours. After that it's only in Resend. Addresses are never logged.
- Sign-up closes for the day after 80 confirmation emails, and altogether at 990 contacts: over 1,000, Resend's free plan refuses
  every alert, to everyone. All contacts in the Resend account count, also those of your other projects.
- Once a day those who unsubscribed are deleted from the segment's contacts, to free their places.
- Sign-up stays closed while `RESEND_SEGMENT_ID`, the segment that gets the alerts, isn't the one people join.

The page links to an accessibility statement, `/accessibility`, which Israeli law asks of many sites. Its text is in `src/web/copy.ts`.
It describes this page as it is here, so read it before you publish, and keep it true when you change the page. It's a draft that
no accessibility expert has checked. Set `ACCESSIBILITY_EMAIL` to an address that someone reads: not everyone has a GitHub account.

To try it on your own computer, use `log` mode, `PUBLIC_URL=http://localhost:4400`, `SIGNUP_OPEN=1` and Turnstile's
[test keys](https://developers.cloudflare.com/turnstile/troubleshooting/testing/). The link is printed instead of sent.

## Sources

The sources are in `config/sources.json`. Restart after a change. Each one has:

- `id`: a short name of your own, unique. Don't give an old id to another source.
- `name`: shown in the email. Sources with the same name, such as a channel's Telegram and site, count as one channel.
- `kind`: `telegram` or `rss`.
- `url`: for Telegram, the channel's public page, `https://t.me/s/<channel>`; for RSS, the feed.
- `intervalSeconds`: how often to read it.
- `cut`: optional. A list of texts. Each post is cut off where the first of them appears, such as a channel's fixed ending.

The word check, the strict phrases and the instructions to the engines were written for Hebrew and English sources
about Israel. They are in `src/words.ts` and `prompts/`.

## The two dials

Each engine has a `dial` from 0 to 100 in `config/judge.json`. Both are at 50. Higher means it sends on weaker
reports. Lower means it must be surer. 0 turns the engine off.

The same file has each engine's model, daily cap and time limit. Restart after a change.

## What happened

```sh
npm run report -- 7
```

It shows the last 7 days: each alert with who raised it, both scores and how it ended, the calls and tokens of each day,
the reports that sent nothing and why, and how long everything took. It holds titles from posts, so it's for you only.

## Replay

The replay runs the service's own judging over past posts, in simulated time, to see which past events would have sent an
email, how fast, and which harmless posts would have sent one by mistake. It can't send mail.
The results so far are for Claude alone, in the [design of the rule](docs/superpowers/specs/2026-12-24-engine-rule-design.md). Treat Gemini's dial as untested.

```sh
npm run replay -- fetch                    # downloads the past posts, about 20 minutes; stops and goes on where it was
npm run replay -- cases --max-calls 300    # the past events and false alarms in replay/cases.json
npm run replay -- full --max-calls 300     # every post from 1 Nov to 22 Dec 2026; run it again to go on
npm run replay -- score                    # what passed and what didn't, without any call
npm run replay -- find "some words"        # searches the downloaded posts
```

`cases` and `full` ask your engines, with the same sign-in and free limits as the service. `--max-calls` is the most new
calls for each engine, failed ones included. Without it nothing is asked. Every answer is saved, so no question is asked
twice.
Run one of them at a time: two would ask the same questions twice.
The posts and answers stay in `replay/data/`, which git ignores.

`score` gives each case one of three results:

- **pass**: a real event sent its first email about one of the posts listed for it, or a harmless one sent none.
- **fail**: it didn't. An email about something else is a fail too.
- **not proven**: it would be a pass, but it hangs on an answer that couldn't be read, had entries dropped, or came only
  after more tries than the service makes (*late*). That isn't enough: the replay is passed when every case passes.

To ask only such questions once more, add `--ask-again` to `cases` or `full`. It first brings the run to its end, and only
then asks them. It can prove a result, but what failed on the first answers stays a fail. In `full`, 1 in 100 questions may
have such an answer.

## Development

```sh
npm test
npm run typecheck
```

The tests use no network, no keys and no real mail.

## License

[MIT](LICENSE)
