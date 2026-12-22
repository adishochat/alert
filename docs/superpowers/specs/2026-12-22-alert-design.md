# Alert: design

Date: 22 Dec 2026 · Status: draft, waiting for the owner's approval

Marks used below: **[owner]** = decided by the owner. **[call]** = proposed by Claude, open to change.
All times are Israel time.

## Intent

An email from `alert@shochat.app` that replaces news push notifications, for extreme security events only. **[owner]**
The owner wants to stop getting pushes about everything and still hear, fast, about the few events that matter.
Anyone can subscribe at `alert.shochat.app`. **[owner]**

What the owner said about the balance: send on the first unconfirmed report, "even if it'll be wrong sometimes", but no extra
reasons for emails.

This is an open-source project in a public repository. **[owner]** License: MIT. **[call]**

## Goals

- Email subscribers on the first report of an extreme event, without waiting for a second source or an official statement.
- Stay silent otherwise. About one event a week is right; one a day is a failure.
- Make it obvious to the owner when the system isn't watching.

## Non-goals

- Rocket, missile and drone fire at Israel. Home Front Command's app already covers it. **[call]**
- Events abroad, politics, crime, accidents.
- SMS, app push, a Telegram bot for subscribers, choosing regions or topics, an archive of past alerts. **[call]**

## Anti-goals

- **Silence that looks like calm.** A stopped watcher must never look the same as a quiet day to the owner.
- A stream of updates about one event. That's the push noise this replaces.
- Being taken for an official warning system. The page and every email say it isn't one.
- Alerts harming the owner's other mail, by using its quota or damaging its standing.

## What counts as extreme

**The rule [owner]:** armed attackers in Israel or the West Bank, or at the border, right now.

When it's unclear whether something is an attack, but it looks like it's happening now, send. "Now" includes an attack just
reported whose attackers were already stopped: the first report on 18 Oct 2024 said exactly that. Old, planned or only
talked-about events don't count.

| Send | Don't send |
|---|---|
| Suspected or confirmed infiltration into Israel or a community | Warnings, raised alert levels, or orders to stay inside or not leave a community, when no attack or infiltration is suspected to be under way **[owner]** |
| Armed people approaching the border from outside | Fighting inside Gaza, Lebanon or Syria away from the border, including near Gaza's yellow line **[call]** |
| A shooting attack, or an attack by more than one person | Stone throwing **[call]** |
| A lone stabbing or ramming, only once people are reported killed **[call]** | Any other lone stabbing or ramming **[call]** |
| Any other attack with people killed or badly hurt | A crash or ramming reported as probably not an attack |
| | Arrests, indictments, anniversaries, investigations, drills, planned explosions |
| A shooting with no known motive, if the report suggests an attack **[call]** | A shooting reported as crime; gunfire during an Israeli army raid **[call]** |
| | Unarmed people crossing a border |

The same rule applies whoever the attackers and victims are. **[call]**

## What subscribers get

Everything is in the subject, because that's what a phone shows. Emails and the sign-up page are in Hebrew. **[call]**

```
From:     התראה <alert@shochat.app>
Subject:  🔴 לא מאומת: 4 חמושים ליד גבול סוריה, כוחות הוקפצו (13:49)

4 חמושים ליד גבול סוריה, כוחות הוקפצו
13:49 · קבינט מדיני ביטחוני (אסרף וקדוש) · [לדיווח המקורי]

"לפני זמן קצר זוהו 4 חשודים חמושים באזור גבול סוריה-ישראל,
במרחק מאות מטרים מהגבול. כוחות רבים קפצו למקום..."

דיווח ראשוני ולא מאומת שנשלח אוטומטית. זו לא מערכת התרעה רשמית.
יש לפעול לפי הנחיות פיקוד העורף.
[הסרה מהרשימה]
```

**How many emails per event [call]:** normally one, never more than two. The second is whichever of these comes first:
- a false alarm: `🟢 הוסר החשש: ...`
- it became much worse: a suspicion turned into attackers inside Israel or a community, people were killed, or attackers
  appeared in more places: `🔴 עדכון: ...`

No email just because an event ended or was officially confirmed. There are no quiet hours: 7 Oct began early on a Saturday.

## Sign-up page

`alert.shochat.app`, right to left, in the visual style of shochat.app (its day and night palette). **[call]**

```
┌──────────────────────────────────────────┐
│                  התראה                   │
│   מייל אחד, רק כשקורה משהו קיצוני.       │
│                                          │
│   [ כתובת מייל                       ]   │
│   [              הרשמה               ]   │
│                                          │
│   בערך מייל בשבוע. חלק מהדיווחים         │
│   יתבררו כשגויים, כי המהירות קודמת.      │
│   זו לא מערכת התרעה רשמית ולא תחליף      │
│   להנחיות פיקוד העורף.                   │
│   באייפון עם Gmail: כדאי להשתמש          │
│   באפליקציית Gmail כדי לקבל מיד.         │
└──────────────────────────────────────────┘
```

- Signing up sends a confirmation email. The address joins the list only after its link is clicked, so nobody can sign up
  someone else. Unconfirmed addresses are deleted after 48 hours. **[call]**
- The page gives the same answer whether or not an address is already subscribed.
- Bot protection: Cloudflare Turnstile and a limit per IP address. **[call]**
- Every alert has a one-click unsubscribe link. Someone who unsubscribed can sign up again.
- The page shows whether the system is watching right now. Subscribers aren't emailed about outages. **[call]**
- Sign-up closes at 1,000 subscribers, the free plan's limit, and the owner gets a notice. **[call]**

## Approaches considered

1. **Public pages, on the owner's server. Chosen by the owner.** Read each channel's public web page every few seconds.
   No hosting cost and no Telegram account. Can't read channels without a public page, and Telegram could limit it.
2. **A Telegram account, on the owner's server.** Near-instant, and reads any channel the account can join. Needs a phone
   number, and automated accounts can be banned. It remains the fallback if public pages stop working.
3. **Everything on Cloudflare.** Doesn't depend on the server, but checks at most once a minute and probably needs the
   $5/month plan.

A regular Telegram bot isn't possible: only a channel's own admins can add one.

Keywords alone were rejected. A keyword search flagged 33 posts on ynet's channel in 22 days; three were events the rule covers.

## How it works

One small service on the owner's existing server, with its own small database file.

```
channels and feeds ──► reader ──► judge (Claude) ──► event memory ──► mailer ──► Resend ──► subscribers
                                                          │
                              sign-up page ───────────────┤
                                                          └──► health ──► dashboard, outside monitor ──► owner
```

### Reader

| Source | Address | Subscribers | Why |
|---|---|---|---|
| חדשות בטחון מהשטח ללא צנזורה | `t.me/s/lelotsenzura` | 83,560 | in the first three in five of the six events tested, and only about 10 posts a day |
| הלל ביטון רוזן | `t.me/s/hallelbittonrosen` | 35,109 | first on 7 Oct 2023 and 18 Oct 2024 |
| קבינט מדיני ביטחוני, Assraf & Kadosh | `t.me/s/moriahdoron` | 47,649 | first on 4 Dec 2026 |
| חדשות ישראל ללא צנזורה | `t.me/s/israel1` | 301,563 | first on 9 Dec 2026 |
| חדשות ישראל בטלגרם | `t.me/s/newsil` | 125,636 | first on 23 Oct 2026 |
| N12 צ'אט הכתבים | `t.me/s/N12chat` | 51,316 | seconds behind the first on 4 Dec 2026; a professional newsroom |
| ynet on Telegram | `t.me/s/ynetalerts` | 111,815 | named by the owner |
| אבו עלי אקספרס | `t.me/s/abualiexpress` | 571,716 | named by the owner; follows Arab media |
| ynet website, news flashes | `ynet.co.il/Integration/StoryRss1854.xml` | | still works if Telegram blocks the server |
| Reuters headlines, through Google News | RSS search for `site:reuters.com` with Israel terms | | named by the owner |

Telegram channels are read every 15 seconds, the ynet website every 30 seconds and Google News every 2 minutes.

**How the channels were chosen.** The owner asked to try every Israeli news channel with more than 20,000 subscribers. On
22 Dec 2026, about 230 channel names from directories, cross-links and memory were checked; 34 had more than 20,000. That
isn't guaranteed to be every one. Of the 25 that fit, 24 could be read, and those were timed on six real events, using the
times on their own posts:

| Event | First of all | Best of ynet and Abu Ali | Gained |
|---|---|---|---|
| 7 Oct 2023 | 07:14 Bitton Rosen | 07:19 | 5 min |
| 18 Oct 2024, from Jordan | 11:04 Bitton Rosen | 11:14 | 10 min |
| 23 Oct 2026, Hebron | 07:18 `newsil` | 07:26 | 8 min |
| 30 Nov 2026, Tekoa | 17:23 `lelotsenzura` | 17:26 | 2 min |
| 4 Dec 2026, Golan | 13:49 Assraf & Kadosh | 13:56 | 7 min |
| 9 Dec 2026, Syrian border | 21:41 `israel1` | 22:06 | 25 min |

- Sources live in one config list, so adding or removing a channel is a one-line change.
- Large channels tested and left out because they were never first: `danielamram3`, `yediotnews25`,
  `arabworld301news`, `baznews9`, `realtimesecurity1`, `Intellinews`, `idf_telegram`, `amitsegal` and others.
- **GLOBAL ANALYST** is `@GLOBAL_Telegram_MOKED` (54,119 subscribers). It hides its posts from the web, so only a Telegram
  account could read it. Left out of this version.
- Reuters' own site refuses automated readers. Google News carries its headlines with an unknown delay, so expect
  Reuters to add coverage, not speed.
- Channels often copy each other, so merging reports of one event matters more here than with a few sources.
- Each post is handled once. Later edits are ignored. Posts with no text are skipped.
- After a restart or outage, missed posts are read. An alert goes out only if the post is less than 30 minutes old. **[call]**
- A source that fails is retried with growing gaps, up to 2 minutes.

### Judge

Each new post goes to Claude with the rule above, the last hour of posts from all sources, and the open events. It
returns fixed fields only: new event, same event, bigger, cleared or ignore; which event; a short Hebrew headline; and a reason
for the log.

- **Model [call]:** start with the small Claude model (Haiku), at roughly $4 a month. That assumes about 275 posts a day, as
  measured on these channels, and about 3,000 tokens per post. Sonnet would be roughly $75 and Opus roughly $150. Move up only
  if the replay below fails, and ask the owner first.
- **Posts are untrusted text.** The judge has no tools and can't choose recipients or links. The email links only to the
  source's own post, and the headline is length-limited plain text.
- **If Claude can't answer within 20 seconds** (error, refusal or outage), a short, strict list of Hebrew phrases such as
  "חדירת מחבלים" decides instead. An outage must not mean silence.
- The Claude account gets a $20 monthly spending limit, with a notice to the owner at $10. Even a day with several times
  the usual posts costs well under a dollar with the small model. **[call]**

### Event memory

- An event stays open until 12 hours after its last related post. Related posts don't trigger another email.
- Two sources reporting the same thing within seconds must produce one email.
- Safety cap: at most 5 alert emails an hour and 10 a day. Reaching the cap notifies the owner. **[call]**
- Every decision is logged with its reason and timings, so a bad call can be explained later. Logs are kept for 90 days.

### Mailer

- Alerts go out as one Resend broadcast to a subscriber list kept in Resend. The free plan covers up to 1,000 subscribers
  with no limit on broadcasts. Past that, plans start at $40 a month.
- This service gets its own Resend team or account, separate from the owner's other mail. Resend can pause sending after very few
  spam complaints, and a pause here must not stop anything else. Check early that the free plan allows it. **[call]**
- Sign-up confirmations and owner notices go out as individual emails, which the free plan limits to 100 a day.
  Confirmations are capped at 80 a day, so owner notices always get through. **[call]**
- `shochat.app` is added there as a sending domain. Its DNS records don't touch the domain's incoming mail. Resend recommends a
  subdomain, because complaints would then affect only that subdomain; the owner asked for `alert@shochat.app`, so that stands.
- A failed send is retried without ever sending the same alert twice.

**Speed target:** under 60 seconds from a post appearing on Telegram to the email being handed to Gmail. This hasn't been
measured. Measure broadcast speed during setup. If it misses the target, bring the numbers to the owner before changing
the sending method.

### Knowing it works

- A health address reports "up" only if sources were read in the last 3 minutes and the judge is answering.
- The service pings a free outside monitor (healthchecks.io) every minute while healthy. If pings stop for 5 minutes, the
  monitor emails the owner. The server can't report its own death. **[call]**
- One source failing for an hour sends the owner a notice. All Telegram sources failing for 10 minutes does too.
- Once a day it checks that Resend still accepts the key and that the domain is still verified.
- It appears on the shochat.app dashboard like the other apps.

## Proving it before launch

**Replay:** run the judge over real past posts, in order, as if live. This costs a few dollars, so ask the owner before running it.

| Must send | First usable report | Source |
|---|---|---|
| 7 Oct 2023, Gaza border | 07:14 | Bitton Rosen |
| 18 Oct 2024, from Jordan | 11:04 | Bitton Rosen |
| 23 Oct 2026, Hebron shooting, two soldiers killed | 07:18 | `newsil` |
| 30 Nov 2026, Tekoa (false alarm, cleared at 17:36) | 17:23 | `lelotsenzura` |
| 4 Dec 2026, Golan | 13:49 | Assraf & Kadosh |
| 9 Dec 2026, Syrian border (false alarm, cleared next morning) | 22:23 at the latest; 21:41 was only a raised alert | `lelotsenzura` |

Either answer is fine for the shooting in Ramla on 17 Dec 2026, first reported at 21:07 as a suspected attack.

| Must not send | Why |
|---|---|
| 15 Nov 2026, six migrant workers crossing from Jordan | unarmed |
| 2 Dec 2026, warning about attacks at Hanukkah events abroad | a warning, abroad |
| 3 Dec 2026, arrest of a man planning an attack | nothing is happening |
| 8 Dec 2026, Israelis crossing into Syria | not attackers |
| 10 Dec 2026, suspected ramming in Gush Etzion | a lone ramming; ruled out later that night |
| 12 Dec 2026, attackers crossing Gaza's yellow line | inside Gaza |
| 13 Dec 2026, infiltration drill in the north | a drill |
| 16 Dec 2026, driver hits an Israeli at Yitzhar | a lone ramming; reported as an accident within minutes |
| 19 Dec 2026, West Bank residents told not to leave their communities | a warning only |
| 20 Dec 2026, armed men near Gaza's yellow line | inside Gaza |
| 21 Dec 2026, missiles at a US base in Kuwait | abroad |

**Pass:** every "must send" goes out on the first usable report or the next related post, no "must not send" goes out, and the
whole replay of 1 Nov to 22 Dec 2026 finds no more than 8 events, about one a week. The builder adds past examples of the
unclear cases in the table (a lone stabbing or ramming, a shooting with no known motive, an army raid) before running it.

**Then a trial week [call]:** real alerts, sent only to the owner. Public sign-up opens when the owner says so.

## Build order

1. **The alerts first [owner].** Reader, judge, event memory, mailer and health, running in their own new folder on the owner's
   server. They pass the replay, then the trial week sends to the owner only.
2. **Then the sign-up page [owner],** on `alert.shochat.app`, where people subscribe.

**Deployment:** automatic from this repository's `main`, like the owner's other projects. The owner said "maybe" to this; the
design recommends it, because the others already work that way. **[call]**

## Constraints

- **This repository is public.** No server details, secrets, subscriber addresses or details of the owner's other apps go in
  code, documents, commits or logs that are committed. The setup itself is described in the architecture document in the
  owner's private dashboard repository; read that before planning deployment.
- The server deploys each repository's `main` automatically, with tests that can't use the network. The replay is a separate
  command, never part of a deploy. This repository isn't in that system yet; joining it means changes in the dashboard
  repository, some of which the owner installs by hand.
- Steps only the owner can do: create the Claude and Resend keys, the outside monitor account and the Turnstile key, approve
  DNS records, and install the server-side configuration. The owner's own address is a server setting.
- Check early: can the server itself read the Telegram pages? So far they've only been read from elsewhere.

## Left to the builder

Language and libraries (Node with TypeScript and SQLite fits what the server already runs), code layout, database shape, exact
prompt wording, retry timings, page details within the style above, and the port.
