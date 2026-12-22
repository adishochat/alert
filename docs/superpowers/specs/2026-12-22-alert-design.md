# Alert: design

Date: 22 Dec 2026 · Status: approved by the owner on 22 Dec 2026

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
| A lone stabbing or ramming, only if people are reported killed within an hour **[call]** | Any other lone stabbing or ramming **[call]** |
| | A post that says only "attack" (פח"ע) and not what kind, even with someone badly hurt. Wait for the next post, from any source, that says what kind. In the real attacks tested that took one to two minutes **[call]** |
| Any other attack with people killed or badly hurt | A crash or ramming reported as probably not an attack |
| | Arrests, indictments, anniversaries, investigations, drills, planned explosions |
| A shooting with no known motive, if the report suggests an attack **[call]** | A shooting reported as crime; gunfire during an Israeli army raid **[call]** |
| | Unarmed people crossing a border |

The same rule applies whoever the attackers and victims are. **[call]**

## The email

Everything below is **[call]** unless marked. Emails and the sign-up page are in Hebrew.

| Kind | Subject | Second line (preview) |
|---|---|---|
| First report | `🔴 דיווח: 4 חמושים ליד גבול סוריה, כוחות הוקפצו` | `לא מאומת · 13:49 · קבינט מדיני ביטחוני` |
| It got bigger | `🔴 עדכון: מחבלים חדרו לישראל מעזה, לפי דובר צה"ל` | `עדכון למייל מ-07:14 · 07:38 · קבינט מדיני ביטחוני` |
| False alarm | `🟢 הוסר החשש: אין חדירת מחבלים בתקוע` | `בהמשך למייל מ-17:23 · 17:36 · N12 צ'אט הכתבים` |
| Confirm sign-up | `אישור הרשמה להתראה` | `נשארה לחיצה אחת לסיום ההרשמה` |

- **Sender:** `התראה <alert@shochat.app>`. The address is **[owner]**.
- **Subject:** a colored dot, one word for the kind, then what happened and where. At most 50 characters, so a phone's lock screen
  should show it whole; check that on a real phone in the trial week. The word "דיווח" marks it as a report, not a fact.
- **Second line:** whether it's confirmed, the time of the post, and who reported it. The time isn't in the subject, because the
  phone already shows when the email arrived.

**Content of a first report:**

```
[דיווח ראשוני, לא מאומת]
4 חמושים ליד גבול סוריה, כוחות הוקפצו
13:49 · קבינט מדיני ביטחוני

"לפני זמן קצר זוהו 4 חשודים חמושים באזור גבול סוריה-ישראל,
במרחק מאות מטרים מהגבול. כוחות רבים קפצו למקום"

( לדיווח המקורי )

מייל נוסף יישלח רק אם החשש יוסר או אם האירוע יתרחב.
──────────
המייל נשלח אוטומטית. זו לא מערכת התרעה רשמית, ויש לפעול לפי הנחיות פיקוד העורף.
[הסרה מהרשימה]
```

- The second email has the same layout. Its label says "עדכון, אושר ממקור נוסף" or "הוסר החשש", it names the time of the first email,
  and it ends with "לא יישלחו מיילים נוספים על האירוע הזה."
- The confirmation email holds one sentence, one button, and a note that the link works for 48 hours and can be ignored.
- The original words are quoted as posted, cut at about 300 characters.
- No pictures, attachments or open and click tracking. Every email also has a plain-text version and a dark version.

**How many emails per event [call]:** normally one, never more than two. The second is whichever of these comes first:
- a false alarm: `🟢 הוסר החשש: ...`
- it became much bigger: a suspicion turned into attackers inside Israel or a community, or attackers appeared in more places:
  `🔴 עדכון: ...`. This one waits for a second source or an official statement, because only the first email needs speed. On
  30 Nov 2026 a single report of a shooting vehicle inside Tekoa came nine minutes before the all-clear.

No email because an event ended, was officially confirmed, or its casualties were announced. After the Hebron shooting the deaths
were published eight hours later. There are no quiet hours: 7 Oct began early on a Saturday.

## Sign-up page

`alert.shochat.app` **[owner]**, right to left, in the visual style of shochat.app (its day and night palette). `alerts.shochat.app`
forwards to it, because people will type both. **[call]**

From top to bottom **[call]**:
1. **התראה**, and one line: "מייל רק כשקורה אירוע ביטחוני חריג, במקום כל ההתראות של אפליקציות החדשות."
2. A live status line: "המערכת פעילה. בדיקה אחרונה: לפני 12 שניות".
3. The form: an email address and a "הרשמה" button. Nothing else is asked. Under it: about one email a week, and a link will be sent
   to confirm.
4. A sample: the subject and second line of a real alert.
5. When an email is sent, and when it isn't, as two short lists that follow the table above.
6. What to know: some emails will be wrong, this isn't an official warning system, the address is used only for alerts, and the code
   is open, with a link to GitHub.

| Version | What it says |
|---|---|
| After signing up | "נשאר צעד אחד": if the address is valid, a confirmation link was sent; check the spam folder |
| Link clicked | "נרשמת": save the sender in contacts; on an iPhone with Gmail, use the Gmail app so emails arrive right away |
| System down | the status line turns red and says no alerts will be sent until it's back; sign-up still works |
| List full | "ההרשמה סגורה כרגע" |
| Unsubscribed | "הוסרת מהרשימה", with a button to sign up again |

- Signing up sends a confirmation email. The address joins the list only after its link is clicked, so nobody can sign up
  someone else. Unconfirmed addresses are deleted after 48 hours. **[call]**
- The page gives the same answer whether or not an address is already subscribed.
- Bot protection: Cloudflare Turnstile and a limit per IP address. **[call]**
- Every alert has a one-click unsubscribe link. Someone who unsubscribed can sign up again.
- The page shows whether the system is watching right now. Subscribers aren't emailed about outages. **[call]**
- Sign-up closes at 1,000 subscribers, the free plan's limit, and the owner gets a notice. **[call]**

## Approaches considered

1. **Public pages, on the owner's server. Chosen by the owner.** Read each channel's public web page every few seconds.
   No hosting cost. Can't read channels that hide their posts from the web, and Telegram could limit it.
2. **A signed-in Telegram account, on the owner's server.** Reads channels that hide their posts from the web, but Telegram can ban
   the account. The owner decided against it: public sources only. **[owner]**
3. **Everything on Cloudflare.** Doesn't depend on the server, but checks at most once a minute and probably needs the
   $5/month plan.

A regular Telegram bot isn't possible: only a channel's own admins can add one.

Keywords alone were rejected. A keyword search flagged 33 posts on ynet's channel in 22 days; three were events the rule covers.

## How it works

One small service on the owner's existing server, with its own small database file.

```
channels and feeds ──► reader ──► judge (Claude and Gemini) ──► event memory ──► mailer ──► Resend ──► subscribers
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

Every source is public and needs no account. **[owner]** The Telegram pages are read every 15 seconds, the ynet website every 30
seconds and Google News every 2 minutes.

**Risk accepted with this design:** Telegram's [content terms](https://telegram.org/tos/content-licensing) allow only ordinary use
and forbid using its data in the "deployment" of AI, on public pages too. Having AI judge posts may break them. The likely cost is
that Telegram blocks the server. The ynet website and Google News would still work, and the owner would get a notice.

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
- Reuters' own site refuses automated readers. Google News carries its headlines with an unknown delay, so expect
  Reuters to add coverage, not speed.
- Channels often copy each other, so merging reports of one event matters more here than with a few sources.
- Each post is handled once. Later edits are ignored. Posts with no text are skipped.
- After a restart or outage, missed posts are read. An alert goes out only if the post is less than 30 minutes old. **[call]**
- A source that fails is retried with growing gaps, up to 2 minutes.

### Judge

New posts go to the judge with the rule above, the last hour of posts from all sources, and the open events. Posts that arrive
together are judged together, one batch at a time. For each post the judge returns fixed fields only: new event, same event, bigger,
cleared or ignore; which event; a short Hebrew headline; whether an official source said it; and a reason for the log.

**Two engines, nothing paid. [owner]** Both judge every batch at the same time:
- **Claude,** the one already on the server, through Claude Code (`claude -p`), using the small model (Haiku).
- **Gemini,** through the owner's own Gemini MCP server. The service calls it directly, so it still works when Claude is down.

**How they decide together [call]:**

| What happens | Result |
|---|---|
| Both would send the same kind of email, or neither would send one | Done. Claude's headline is used |
| They disagree | Claude looks once more, with Gemini's answer and reason in front of it, and decides. If it can't within 10 seconds, the email goes out |
| Claude would send, and Gemini hasn't answered 5 seconds later | Send. Speed comes first |
| Claude wouldn't send | Wait for Gemini, up to 20 seconds in all, because it may have caught something |
| Only one engine answers | It decides alone |
| Neither answers | A short, strict list of Hebrew phrases such as "חדירת מחבלים" decides. An outage must not mean silence |

Claude has the last word because it did better in the first test. The replay scores Claude alone, Gemini alone and the two together, and
the rule changes if the numbers say so.

- **Measured on 22 Dec 2026,** in a cloud workspace and not on the server, on 14 of the real posts below. The instructions had
  examples from the same events, so only the replay proves them.

  | | Right | Time per batch | Failed calls |
  |---|---|---|---|
  | Claude, small model, each post judged twice | 28 of 28 | 3 to 6 s | 0 of 6 |
  | Gemini 3.5 Flash-Lite | 9 of 10 | 8 to 13 s | 1 of 4, busy |
  | Gemini 3.8 and 3.6 Flash | no answers | | 4 of 4, busy or over 60 s |

  Gemini's one mistake was sending the 16 Dec Yitzhar post that says only "attack". So Gemini starts with Flash-Lite, and the model is a
  setting.
- **Keeping Gemini free.** The models above cost nothing on Google's free tier, within a daily limit that only the owner can see in
  Google AI Studio. The owner checks that the key's project has no billing, because with billing every call is charged. On the free
  tier Google may use what it's sent, so it gets public posts only, never subscriber addresses.
- **The Gemini MCP address contains its password.** It's a server setting, and it never appears in code, logs or error messages.
- **Posts are untrusted text.** Claude Code runs with every tool off, no connected services, no saved settings and an empty working
  folder, so a post can't make it do anything on the server. Neither engine can choose recipients or links. The email links only to
  the source's own post, and the headline is length-limited plain text.
- **Shared limit.** About 275 posts a day come out of the same plan allowance as the owner's own Claude use. If it runs out, Gemini
  carries on alone.
- **Don't use `--bare`.** It ignores a plan login, and the [documentation](https://code.claude.com/docs/en/headless) says it will
  become the default for `-p`. Pin the Claude Code version and test before updating.
- **Each engine can be switched off in the settings.** Anyone who runs their own copy brings their own access.
- **Risk:** Anthropic's [rules](https://code.claude.com/docs/en/legal-and-compliance) describe a plan login as being for ordinary
  individual use, and say people building services should use a paid key. The owner doesn't want anything paid. Once the public can
  sign up, Anthropic could limit the owner's Claude account. The free way around it is to switch Claude off at that point and let
  Gemini judge alone, if the replay shows it's good enough. The owner decides before sign-up opens.

### Event memory

- An event stays open until 12 hours after its last related post. Related posts don't trigger another email.
- Two sources reporting the same thing within seconds must produce one email.
- Safety cap: at most 5 alert emails an hour and 10 a day. Reaching the cap notifies the owner. **[call]**
- Every decision is logged with its reason and timings, so a bad call can be explained later. Logs are kept for 90 days.

### Mailer

- Alerts go out as one Resend broadcast to a subscriber list kept in Resend. The free plan covers up to 1,000 subscribers
  with no limit on broadcasts. Past that, plans start at $40 a month, so the list stops at 1,000.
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

- A health address reports "up" only if sources were read in the last 3 minutes and Claude or Gemini is answering.
- The owner gets a notice when Claude hasn't answered for 10 minutes of trying, or Gemini for 6 hours. Gemini is often busy, so a
  shorter wait would only add noise.
- The service pings a free outside monitor (healthchecks.io) every minute while healthy. If pings stop for 5 minutes, the
  monitor emails the owner. The server can't report its own death. **[call]**
- One source failing for an hour sends the owner a notice. All Telegram sources failing for 10 minutes does too.
- Once a day it checks that Resend still accepts the key and that the domain is still verified.
- It appears on the shochat.app dashboard like the other apps.

## Proving it before launch

**Replay:** run the judge over real past posts, in order, as if live. That's more than 14,000 posts, which would use a noticeable part
of the plan's allowance, so ask the owner when to run it, and spread it out.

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
| 10 Dec 2026, suspected ramming in Gush Etzion | first posted only as "attack", then as a lone ramming with a light injury; ruled out that night |
| 12 Dec 2026, attackers crossing Gaza's yellow line | inside Gaza |
| 13 Dec 2026, infiltration drill in the north | a drill |
| 16 Dec 2026, driver hits an Israeli at Yitzhar | a lone ramming with no deaths; the army later called it an accident |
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

- **Nothing paid, now or after launch. [owner]** Every service used stays on its free plan, and reaching a free limit stops or slows
  something rather than charging.
- **This repository is public.** No server details, secrets, subscriber addresses or details of the owner's other apps go in
  code, documents, commits or logs that are committed. The setup itself is described in the architecture document in the
  owner's private dashboard repository; read that before planning deployment.
- The server deploys each repository's `main` automatically, with tests that can't use the network. The replay is a separate
  command, never part of a deploy. This repository isn't in that system yet; joining it means changes in the dashboard
  repository, some of which the owner installs by hand.
- Steps only the owner can do: sign in Claude on the server, provide the Gemini MCP address and the Resend key, confirm the Gemini key has no billing, create the outside monitor account and the Turnstile key, approve
  DNS records, and install the server-side configuration. The owner's own address is a server setting.
- Check early, on the server itself: can it read the Telegram pages; how is Claude signed in, and can this service use that login;
  and does the Gemini MCP answer from there? None of this has been checked yet.

## Left to the builder

Language and libraries (Node with TypeScript and SQLite fits what the server already runs), code layout, database shape, exact
prompt wording, retry timings, page details within the style above, and the port.
