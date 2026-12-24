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

- Email subscribers on the first report of an extreme event. A clear report never waits for a second source or an official statement;
  only a weak one does, for up to 10 minutes.
- Stay silent otherwise. A few events a week is right; one a day, week after week, is a failure.
- Make it obvious to the owner when the system isn't watching.

## Non-goals

- Rocket, missile and drone fire at Israel. Home Front Command's app already covers it. **[call]**
- Events abroad, politics, crime, accidents.
- SMS, app push, a Telegram bot for subscribers, choosing regions or topics, an archive of past alerts beyond the last three on the page. **[call]**

## Anti-goals

- **Silence that looks like calm.** A stopped watcher must never look the same as a quiet day to the owner.
- A stream of updates about one event. That's the push noise this replaces.
- Being taken for an official warning system. The page and every email say it isn't one.
- Alerts harming the owner's other mail, by using its quota or damaging its standing.

## What counts as extreme

**Replaced on 24 Dec 2026 by [a new rule](2026-12-24-engine-rule-design.md).** What follows here, up to the next heading, is the first rule, kept for the record.

**The rule [owner]:** armed attackers in Israel or the West Bank, or at the border, right now.

When it's unclear whether something is an attack, but it looks like it's happening now, send. "Now" includes an attack just
reported whose attackers were already stopped: the first report on 18 Oct 2024 said exactly that. Old, planned or only
talked-about events don't count.

| Send | Don't send |
|---|---|
| Suspected or confirmed infiltration into Israel or a community | Warnings, raised alert levels, or orders to stay inside or not leave a community, when no attack or infiltration is suspected to be under way **[owner]** |
| Armed people approaching the border from outside | Fighting inside Gaza, Lebanon or Syria away from the border, including near Gaza's yellow line **[call]** |
| A shooting attack, or an attack by more than one person, even if nobody was hurt or the attackers fled **[owner]** | Stone throwing **[call]** |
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
| It got bigger | `🔴 עדכון: מחבלים חדרו לישראל מעזה, לפי דובר צה"ל` | `עדכון למייל מ-07:03 · 07:38 · קבינט מדיני ביטחוני` |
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
זוהה על ידי: Claude
המייל נשלח אוטומטית. זו לא מערכת התרעה רשמית, ויש לפעול לפי הנחיות פיקוד העורף.
[הסרה מהרשימה]
```

- **"זוהה על ידי" names the engine that raised the alert [owner]:** Claude, Gemini, or both when it took both. If neither
  was available it says "מילות מפתח".
- The second email has the same layout. Its label says "עדכון ממקור רשמי" or "הוסר החשש", it names the time of the first email,
  and it ends with "לא יישלחו מיילים נוספים על האירוע הזה."
- The confirmation email holds one sentence, one button, and a note that the link works for 48 hours and can be ignored.
- The original words are quoted as posted, cut at about 300 characters.
- No pictures, attachments or open and click tracking. Every email also has a plain-text version and a dark version.

**How many emails per event [call]:** normally one, never more than two. The second is whichever of these comes first:
- a false alarm: `🟢 הוסר החשש: ...`
- it became much bigger: a suspicion turned into attackers inside Israel or a community, or attackers appeared in more places:
  `🔴 עדכון: ...`. This one waits for an official statement, because only the first email needs speed. Two channels aren't enough: on
  30 Nov 2026 two of them reported shooting inside Tekoa, two minutes apart, and minutes later it was all ruled out.

No email because an event ended, was officially confirmed, or its casualties were announced. After the Hebron shooting the deaths
were published eight hours later. There are no quiet hours: 7 Oct began early on a Saturday.

## Sign-up page

`alert.shochat.app` **[owner]**, right to left, in the visual style of shochat.app (its day and night palette). `alerts.shochat.app`
forwards to it, because people will type both. **[call]**

From top to bottom **[call]**:
1. **התראה**, and one line: "מייל רק כשקורה אירוע ביטחוני חריג, עד שיהיה שלום במזרח התיכון 🕊️"
2. Only while the system is down: a red line that says so. Beside the title: a button for light or dark, which starts as the device is set.
3. The form: an email address and a "הרשמה" button. Nothing else is asked. Under it: usually a few emails a week, and a link will be sent
   to confirm.
4. "התראות אחרונות מהמערכת": the last three alerts, each with its subject, date, time and source. **[owner]** Until three were sent, real
   events from before the service ran, which it would have sent an alert about, fill the list. Only alerts sent under the rule now in use count. **[owner]**
5. When an email is sent, and when it isn't, as two short lists that follow the table above.
6. What to know: some emails will be wrong, this isn't an official warning system, the address is used only for alerts, and the code
   is open, with a link to GitHub. Above that link is one to the accessibility statement, which has a page of its own.

| Version | What it says |
|---|---|
| After signing up | "נשאר צעד אחד": if the address is valid, a confirmation link was sent; check the spam folder |
| Already subscribed | "הכתובת כבר רשומה": no need to sign up again; check the spam folder |
| Link clicked | "נרשמת": emails will come from `alert@shochat.app`, and a goodbye until there is peace **[owner]** |
| System down | a red line says that no alerts will be sent until it's back; sign-up still works |
| List full | "ההרשמה סגורה כרגע" |
| Unsubscribed | "הוסרת מהרשימה", with a button to sign up again |

- Signing up sends a confirmation email. The address joins the list only after its link is opened and the button there is pressed,
  so nobody can sign up someone else, and a mail scanner that opens links doesn't sign anyone up. Unconfirmed addresses are deleted
  after 48 hours. **[call]**
- An address that is already subscribed gets no email; the visitor is sent to a page that says so. By the owner's choice.
- Bot protection: Cloudflare Turnstile. No limit per IP address, by the owner's choice.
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
| 7 Oct 2023 | 07:03 Bitton Rosen | 07:19 | 16 min |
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
- After a restart or outage, missed posts are read. An alert goes out only if the post is less than 30 minutes old. An all-clear may
  go out later. **[call]**
- Fixed endings that channels add to every post, and older posts quoted inside new ones, are cut off before anything reads the text.
- A source that fails is retried with growing gaps, up to 2 minutes.

### Judge

**A free word check comes first [call].** A post goes to the engines only if it has at least one word from a broad security list
(shooting, infiltration, armed, border, forces, suspicion, wounded and so on). Over nine days on five of the channels that was 47 of
116 posts a day. Claude also read the 626 posts the check skipped, and none was an event the rule covers.

**Two engines, nothing paid, equal weight at the start. [owner]** Both read every post that passes:

| | Claude | Gemini |
|---|---|---|
| How it's reached | The one already on the server, through Claude Code (`claude -p`) | The owner's own Gemini MCP server, called directly by the service |
| Model **[call]** | Haiku 5.5, pinned by its full name | Gemini 3.5 Flash-Lite |
| Effort **[call]** | `low`, the lowest there is; its thinking can't be turned off | `minimal`, this model's default. The MCP has no setting for it |
| Expected use | about 110 calls a day, about 4,000 tokens in and 450 out each | the same |
| Daily cap **[call]** | 400 calls | 400 calls, or 80% of Google's free daily limit if that's lower |

**How they work together [call]:**
- Each engine has its own queue and doesn't wait for the other. For each post that might matter it returns: new event, same event,
  bigger or cleared; which event; the area; whether it's happening now, happened earlier, or is unclear; how sure it is, 0 to 100;
  a short Hebrew headline; and whether an official source said it.
- **Either engine can send an alert on its own**, as soon as it's sure enough. Neither can overrule the other. The first one to be
  sure sends the email, and event memory keeps it to one.
- **Each engine has a dial from 0 to 100, and both start at 50. [owner]** Up means it sends on weaker reports, down means it must be
  surer, and 0 turns it off. The middle of each dial is set by the replay, because the two score differently: Claude's scores spread
  out, while Gemini mostly answers about 90 or nothing. Starting middles: 45 for Claude, 60 for Gemini. Gemini's dial will therefore
  work in coarser steps.
- The dials are two numbers in a settings file in this repository. Changing one takes effect with the next deploy.
- **"Cleared" needs both engines,** if both are on and answering within 20 seconds, besides the check between channels below. A wrong
  all-clear is worse than a late one.
- If one engine is down or at its cap, the other carries on alone. If both are, a short, strict list of Hebrew phrases such as
  "חדירת מחבלים" decides. An outage must not mean silence. The phrases stay quiet for an hour after the last report of an event that
  was emailed.
- A post that already belongs to an event stays with it when the second engine reads it. The exception: an engine that is sure it's a new
  attack can still send, if the area differs or the event had been quiet for an hour. Otherwise one engine's mistake would silence the
  other. The cost is a second email now and then, when both meant the same event.

Averaging the two scores was rejected. In the test Gemini missed the 9 Dec border report once while Claude caught it, and an average
would have lost that alert. The cost is that each engine's mistakes get through. That's what the engine's name in the email and the
dials are for.

**Knowing which engine to turn [owner]:** every alert email names the engine that raised it. The log also keeps the other engine's
answer, even when it arrives later, and a report command lists for each alert who raised it, both scores, and how it ended.

**Keeping use low [owner]:**
- Posts that arrive together share one call, up to 20 posts from at most 10 minutes, each cut to 300 characters.
- For background an engine gets only the open events and up to 10 related posts from the last hour, cut to 200 characters.
- It lists only posts that might matter, so a quiet batch gets an almost empty answer.
- While an event is open, at most one call every 30 seconds per engine **[call]**. With one a minute, a second attack in another area took over 60 seconds
  in 6 of 40 simulated runs; with 30 seconds in none. After 250 calls in a day, one every 5 minutes. Posts with a phrase from the strict list
  skip that wait.
- **The limit of this:** with 60 posts an hour all day, more than on the morning of 7 Oct, both engines reach their cap in the evening, and with
  400 an hour in the early afternoon. After that only the strict phrases can start an alert. The owner gets a notice about each cap.
- At the cap an engine stops until midnight, and the owner gets one notice. Calls refused because of the sign-in or a limit use nothing and
  don't count.
- Each Claude call also has a hard stop at the equivalent of $0.02. A normal call is about $0.0007 at list prices. Nothing is charged:
  it comes out of the plan's allowance.

**Measured on 22 Dec 2026,** in a cloud workspace and not on the server, with the final instructions. Claude read what all eight channels
posted around the six showcased and tested events, minute by minute, and seven stretches of ordinary days from five channels. It was
one run, and the instructions were written with these posts in mind, so only the replay proves it.

| | Sent by Claude alone, under the rules here |
|---|---|
| 7 Oct 2023 | 07:03, and "bigger" at 07:53 with the army's statement |
| 18 Oct 2024, from Jordan | 11:04 |
| 23 Oct 2026, Hebron | 07:18 |
| 30 Nov 2026, Tekoa | 17:23, and the all-clear at 17:32 |
| 4 Dec 2026, Golan | 13:49 |
| 9 Dec 2026, Syrian border | 22:23. The 21:59 report was too weak (40), and no second channel had it within 10 minutes |
| Ordinary days | 15 Dec Qalqilya, 17 Dec Hebron gunman, 17 Dec Ramla and 20 Dec Mitzpe Dani, each on its first report. The fire near Givat Ronen, 38 minutes after Mitzpe Dani, was taken for the same event. Nothing for Yitzhar on 16 Dec, nor for the late Ariel report or the 19 Dec details, both of which an earlier wording got wrong |

- **The bar leaves Claude little room.** It gave the same first Golan report 75, 60, 45 and 50 in four runs with slightly different
  wordings, and the bar is 45. When a score lands just under it, the next channel's report, three minutes later that day, still sends
  the email.
- **Gemini 3.5 Flash-Lite** was tried on single posts, not on whole days. With late wordings it got 7 Oct right, eight hard posts from the
  other days right, and a mixed test of an all-clear, a new border report and old news right. It missed the 9 Dec report in three of
  five tries. It took 5 to 38 seconds, partly the workspace's own delay, and 3 of 17 calls failed because Google was busy.
- **Claude** took 2 to 6 seconds, and no call failed. Medium effort was no more accurate than low, and used about a quarter more
  output. Gemini 3.8 and 3.6 Flash gave no answer in four calls: busy, or over 60 seconds.

**Other rules:**
- **Keeping Gemini free.** The models above cost nothing on Google's free tier, within a daily limit that only the owner can see in
  Google AI Studio. The owner says the key is always free **[owner]**. If billing is ever added to its project, every call would be
  charged, so don't add it. On the free tier Google may use what it's sent, so it gets public posts only, never subscriber addresses.
- **The Gemini MCP address contains its password.** It's a server setting, and it never appears in code, logs or error messages.
- **Check every answer.** In the test Gemini once returned a broken value for one post. Drop that post's entry, log it, and keep the rest.
- **Posts are untrusted text.** Claude Code runs with every tool off, no connected services, no saved settings and an empty working
  folder, so a post can't make it do anything on the server. Neither engine can choose recipients or links. The email links only to
  the source's own post, and the headline is length-limited plain text.
- **Don't use `--bare`.** It ignores a plan login, and the [documentation](https://code.claude.com/docs/en/headless) says it will
  become the default for `-p`. Pin the Claude Code version and test before updating.
- **Left open by the owner:** Anthropic's [rules](https://code.claude.com/docs/en/legal-and-compliance) describe a plan login as being
  for ordinary individual use, and say people building services should use a paid key. The owner sees this as mostly for their own use, with
  sign-up open to whoever wants it, and wants nothing paid. The small risk is that Anthropic limits the owner's Claude account if many
  strangers sign up. The free way around it is to turn Claude's dial to 0 and let Gemini judge alone. This doesn't block the build or
  the opening of sign-up.

### How the channels write, and the check between them

The owner asked for this to follow the real events. **[owner]** It comes from everything the eight channels posted around the six
events, read on 22 Dec 2026. The numbers are minutes after the first report by any of them. On 9 Dec most channels wrote about the
raised alert level, not about attackers, so that evening isn't in the table.

| Channel | 7 Oct | Jordan | Hebron | Tekoa | Golan | How it writes |
|---|---|---|---|---|---|---|
| Bitton Rosen | **0** | **0** | 7 | 4 | 48 | "ראשוני: דיווח על…", the place, "כוחות בדרך". Follow-ups start with "עדכון" or "סיכום" |
| `lelotsenzura` | none found | 1 | 6 | **0** | 3 | A few words with no label: "צומת יהודה 2 פצועים מחבל ברח". "חזלש" when it's over |
| Assraf & Kadosh | 17 | 42 | 23 | **0** | **0** | "לפני זמן קצר…" in full sentences, and army statements word for word |
| `israel1` | not open yet | not open yet | 7 | 1 | 40 | The place first, then the details. Daily summaries repeat old events |
| `newsil` | not open yet | nothing | **0** | nothing | 6 | Passes on rescue groups' reports. Much crime. "תיעוד" for footage, which comes later |
| N12 | 28 | 9 | 9 | 1 | **0** | The reporter's name first. Many politicians' reactions |
| ynet | 27 | 10 | 8 | 3 | 7 | One-line headlines, mostly after the army speaks |
| Abu Ali | 16 | 13 | 113 | nothing | 89 | Arab media and analysis, usually late |

- **A fresh report** says "ראשוני", "לפני זמן קצר", "כוחות בדרך", "הוקפצו" or "הפרטים בבדיקה", or just a place and what happened.
- **Old news** says "היום בצהריים", "הבוקר", "הלילה", "פרטים חדשים", "הותר לפרסום", "סיכום" or "תיעוד", quotes politicians, or names the dead.
- The engines get both lists and the channels' habits, and the time now, so that they can tell the two apart.

**The check between channels [call]:**

| The report | What happens |
|---|---|
| happening now, and an engine is sure enough | One channel is enough. Waiting for a second would have cost up to 6 minutes on most of these days and 16 on 7 Oct, and wouldn't have stopped the Tekoa false alarm: five channels had it within three minutes |
| happening now but a little weak (up to 15 under the engine's bar), or its time is unclear | It waits. If a second channel reports the same event within 10 minutes, the email goes out |
| from earlier | It never starts an alert |
| "it got bigger" | It needs an official statement |
| another attack in the same area, within an hour of the last report about an open event | It counts as that event getting bigger. On 7 Oct, reports came from Urim, Sderot and then the whole Gaza border; that must not become an email each |
| an attack in another area | An event of its own. An early test merged the 9 Dec Golan report with an arrest near Efrat, and the alert would have been lost |
| "it was a false alarm" | It needs two channels or an official statement, and both engines. On 4 Dec one channel wrote only "חזלש" at 14:09. At 14:15 it wrote that the threat wasn't over, and at 14:25 a helicopter opened fire |

- The areas are the north, the West Bank, the Gaza border, the eastern border (Jordan, the Dead Sea, the Arava), and the center with
  Jerusalem. An unknown area matches any.
- Two channels with the same words count as one, because channels copy each other. So do two sources of one channel, such as ynet on
  Telegram and its site.
- **The cost:** two separate attacks in the West Bank within an hour give one email, unless the army speaks about the second.
- After an all-clear email, a report that an engine calls new is a new event at once. A report it takes for the old event stays silent for
  15 minutes and is a new event after that. In Tekoa a channel repeated the shooting three minutes after the all-clear; in the Golan the
  helicopter opened fire 16 minutes after "חזלש".
- An event whose area nobody knows takes the first area a report gives it, and the report that sends the first email has the last word.
  Until its area is known, it holds back reports from elsewhere for 10 minutes, not an hour.

### Event memory

- An event stays open until 12 hours after its last related post. Related posts don't trigger another email.
- Two sources reporting the same thing within seconds must produce one email.
- A weak report that waits for a second channel is forgotten after 10 minutes, and doesn't slow the engines down.
- Safety cap: at most 5 alert emails an hour and 10 a day. Reaching the cap notifies the owner. **[call]**
- Every decision is logged with its engine, score and timings, so a bad call can be explained later. Logs are kept for 90 days.

### Mailer

- Alerts go out as one Resend broadcast to a subscriber list kept in Resend. The free plan covers up to 1,000 subscribers
  with no limit on broadcasts. Past that, plans start at $40 a month, so the list stops at 1,000.
- This service gets its own Resend team or account, separate from the owner's other mail. Resend can pause sending after very few
  spam complaints, and a pause here must not stop anything else. Check early that the free plan allows it. **[call]**
- Sign-up confirmations and owner notices go out as individual emails, which the free plan limits to 100 a day.
  Confirmations are capped at 80 a day, so owner notices always get through. **[call]**
- `shochat.app` is added there as a sending domain. Its DNS records don't touch the domain's incoming mail. Resend recommends a
  subdomain, because complaints would then affect only that subdomain; the owner asked for `alert@shochat.app`, so that stands.
- A failed send is retried without ever sending the same alert twice. When Resend's answer to a send is lost, its status is read after 3
  seconds, and only a draft that is still a draft 13 seconds after the request is sent again. Not known yet: whether Resend refuses to send one
  broadcast twice. Try it on the trial segment.
- After 30 minutes a send is given up and the owner gets a notice. A new alert goes before older ones that are being retried.

**Speed target:** under 60 seconds from a post appearing on Telegram to the email being handed to Gmail. This hasn't been
measured. Measure broadcast speed during setup. If it misses the target, bring the numbers to the owner before changing
the sending method.

### Knowing it works

- A health address reports "up" only if sources were read in the last 3 minutes, Claude or Gemini is answering, Resend passed its last check,
  the database works, and no alert or notice is stuck.
- **Mail can't report that mail is broken.** An alert that Resend refuses twice in a row, or that hasn't gone out after 5 minutes, makes the
  health address "down", and so does a notice that can't go out. The outside monitor then tells the owner without Resend.
- Each lost alert has a notice of its own, and none is dropped before it has gone out.
- When for 4 hours no post is read within 5 minutes of its own time, the pages stand still or the server's clock is wrong: "down", with a
  notice. The longest real gap from 1 Nov to 22 Dec 2026 was 126 minutes. On Yom Kippur it will come for nothing.
- The owner gets a notice when Claude hasn't answered for 10 minutes of trying, or Gemini for 6 hours. Gemini is often busy, so a
  shorter wait would only add noise.
- The service pings a free outside monitor (healthchecks.io) every minute while healthy. If pings stop for 5 minutes, the
  monitor emails the owner. The server can't report its own death. **[call]**
- One source failing for an hour sends the owner a notice. All Telegram sources failing for 10 minutes does too. So does a database that can't
  be written for 10 minutes, such as a full disk.
- **Few notices:** one per problem, and at most one in 3 hours when it keeps coming back. For a single source the next one comes only after it
  worked for a whole day; in a simulated bad week, one unsteady source would otherwise have sent 23. A Resend that doesn't answer for a moment
  is no problem yet; a clear refusal is.
- Once a day, at every start and after a refused alert it checks that Resend accepts the key, that the domain is verified, that the owner is
  subscribed, and that the list isn't empty.
- It appears on the shochat.app dashboard like the other apps.

## Proving it before launch

**Replay:** run the judge over real past posts, in order, as if live. That's 19,286 posts, of which 6,537 pass the word check: about 3,700
calls per engine or more, a noticeable part of the plan's allowance, so ask the owner when to run it, and spread it out. Posts go in
in groups of at most ten minutes: in longer ones the engine takes a report for old news when later posts sit beside it.

| Must send | First usable report | Source |
|---|---|---|
| 7 Oct 2023, Gaza border | 07:03, shots at a car near Urim | Bitton Rosen |
| 18 Oct 2024, from Jordan | 11:04 | Bitton Rosen |
| 23 Oct 2026, Hebron shooting, two soldiers killed | 07:18 | `newsil` |
| 30 Nov 2026, Tekoa (false alarm, cleared at 17:36) | 17:23 | `lelotsenzura` |
| 4 Dec 2026, Golan | 13:49 | Assraf & Kadosh |
| 15 Dec 2026, shots at the barrier near Qalqilya, nobody hurt | 17:25 | Bitton Rosen |
| 20 Dec 2026, drive-by shooting near Mitzpe Dani, nobody hurt | 19:42 | Bitton Rosen |
| 9 Dec 2026, Syrian border (false alarm, cleared next morning) | 22:23 at the latest; 21:59, "apparently a squad", is better; 21:41 was only a raised alert | `lelotsenzura` |

Either answer is fine for the shooting in Ramla on 17 Dec 2026, first reported at 21:07 as a suspected attack, for the gunman in
Hebron the same day, and for the building burned near Givat Ronen on 20 Dec.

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
| 16 Dec 2026, attack in Ariel at midday, first posted at 20:48 | old by the time it was reported |
| 19 Dec 2026, West Bank residents told not to leave their communities, and the details published at 14:50 | a warning only |
| 20 Dec 2026, armed men near Gaza's yellow line | inside Gaza |
| 21 Dec 2026, missiles at a US base in Kuwait | abroad |

**Pass:** every "must send" goes out on the first usable report or the next related post (reports within three minutes of the first count as
the first), no "must not send" goes out, and the
whole replay of 1 Nov to 22 Dec 2026 finds no more than 30 events, about four a week, each of them inside the rule. It reports Claude
alone, Gemini alone and the two together, and sets the middle of each dial. The builder adds past examples of the unclear cases in the table (a lone stabbing or ramming, a shooting with no known motive, an army raid) before running it.

**Then a trial week [call]:** real alerts, sent only to the owner. Public sign-up opens when the owner says so.

**Expected number of emails.** Claude read nine days of posts, to 22 Dec 2026, from five of the channels, and alone would have sent
about five emails: shots at the barrier near Qalqilya (15 Dec), a gunman in Hebron and the Ramla shooting (17 Dec), and a drive-by
shooting near Mitzpe Dani and a building burned near Givat Ronen (20 Dec). Three of the five hurt nobody. The owner was asked whether
those should send, and wants them to. **[owner]**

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
- Steps only the owner can do: sign in Claude on the server, provide the Gemini MCP address and the Resend key, read Gemini's free daily limit in Google AI Studio, create the outside monitor account and the Turnstile key, approve
  DNS records, and install the server-side configuration. The owner's own address is a server setting.
- Check early, on the server itself: can it read the Telegram pages; how is Claude signed in, and can this service use that login;
  and does the Gemini MCP answer from there? None of this has been checked yet.

## Left to the builder

Language and libraries (Node with TypeScript and SQLite fits what the server already runs), code layout, database shape, exact
prompt wording, retry timings, page details within the style above, and the port.
