# A new rule for the engine: design

Date: 24 Dec 2026 · Status: approved by the owner on 24 Dec 2026

It replaces "What counts as extreme" in the [first design](2026-12-22-alert-design.md). The rest of that design stands.

Marks: **[owner]** = decided by the owner. **[call]** = proposed by Claude, open to change. All times are Israel time.

## Intent

The alert should come for events that take people by surprise and change the situation, and not for every attack. **[owner]**
The owner judged it by past events: 7 Oct 2023, the Dead Sea infiltration of 18 Oct 2024, the Golan on 4 Dec 2026, and the fall
of the Syrian regime on 8 Dec 2024. Tekoa on 30 Nov 2026, alone, wasn't enough.

Only the engine changes. The email, the mailer and the sign-up page stay as they are. **[owner]**

## The new rule

| Send | Don't send |
|---|---|
| **1. Infiltration.** Armed attackers who crossed the border, are at it or are approaching it. A suspicion is enough, on the first report **[owner]** | An infiltration into one West Bank community alone, suspected or confirmed, such as Tekoa **[owner]** |
| Infiltrations into two or more communities, in the West Bank too **[owner]**, reported within about an hour of each other **[call]** | A shooting attack in the West Bank **[call]** |
| Shooting near the border with Gaza, Lebanon, Syria, Jordan or Egypt **[call]** | Shots at the barrier around the West Bank, which isn't such a border **[call]** |
| Signs of a try to raid Israel from Syria, such as unexplained shooting near an army post in southern Syria **[owner]** | A lone attacker who was killed before he entered Israel, also at the yellow line in Gaza **[owner]** |
| Attackers holding a community or a base **[call]** | A shooting, stabbing or ramming inside Israel by attackers who didn't infiltrate, as in Jaffa on 1 Oct 2024 **[owner]** |
| **2. Collapse next door.** The regime or the army of Syria, Lebanon, Jordan or Egypt falls: the ruler flees, the capital is taken, the army gives up. For Syria that means 8 Dec 2024, not the weeks before **[owner]** | A rebel offensive, cities that fall, tension, unrest, forecasts of a collapse **[owner]** |
| **3. Wide surprise attack on Israel** that has started: missiles from another state, or a barrage far beyond the usual **[owner]** | Warnings that one is coming; the usual rockets and drones; further barrages of the same attack |
| **4. Anything else extreme or massive,** also of a kind that never happened before **[owner]**: a sudden security event that has happened, on a scale far beyond the attacks Israel knows. For example a chemical or nuclear event, the killing of a head of state, a neighbor's army on the move, an attack that cuts power or communications across the country, or dozens killed in one attack **[call]** | An event that is only big news: politics, protests, the economy, crime, accidents, weather and natural disasters **[call]** |
| | Anything Israel starts: strikes, raids, a ground operation, entering new territory **[owner]** |

**Part 4 against the "don't send" column [call]:** an ordinary shooting, stabbing or ramming inside Israel stays silent, also with several killed. Dozens
killed, or attacks in several cities at once, are part 4. Nothing turns a warning, or something Israel started, into an alert.

Still never: arrests, drills, crime, unarmed crossings, old news, fighting inside Gaza, Lebanon or Syria away from the border.

What changes for events the service was tested on: Hebron (23 Oct), Tekoa (30 Nov), Qalqilya (15 Dec) and Mitzpe Dani (20 Dec) used to send and
no longer do.

**What the rule about communities costs:** the alert comes with the report about the second one, not the first.

## What the channels really wrote

Read on 24 Dec 2026 from the eight channels' public pages.

- **8 Dec 2024.** 02:49 CNN is quoted that Damascus has fallen militarily, 04:23 "after Assad left Damascus", 04:44 "the rebels claim: the regime
  has fallen", 05:07 a second channel says it fell. The Israeli army's entry into the buffer zone was first reported at 05:57 and confirmed at 08:33. So the fall itself gives the earliest alert.
- **Today's engine can't see it.** The 04:44 post doesn't pass the free word check. When Claude was asked about it anyway, with today's
  instructions, it ignored it, and gave the Golan report beside it 70.
- **7 Oct 2023.** Part 3 can alert before the infiltration was known: 06:33 "missiles at a large number of areas, also greater Tel Aviv", 06:42
  "heavy fire from Gaza". The first report of shooting was at 07:03.
- **1 Oct 2024.** Missiles from Iran: 19:31. For over an hour before that there were only warnings, which must stay silent.
- **Waiting for a second channel is wrong for a collapse too.** On 8 Dec, from the 04:44 report, it would have cost 23 minutes. So all three parts use today's way:
  a sure report sends at once, and a weaker one waits up to 10 minutes for a second channel.

## Approaches

1. **Change the engine's one question. Chosen. [owner]** The simplest, no added calls per post, and one place to read the rule. The risk is that new
   wording moves the scores of events that work today, so the whole set of past events is run again.
2. **A second engine beside it.** Keeps the old alerts for other people. About twice the calls, and the owner doesn't need the old alerts.
3. **Today's question plus a filter on its alerts, and a separate question for the rest.** Also only protects the old alerts, with more parts.

## The exact changes

### 1. The instructions: `prompts/judge.txt`

The first two paragraphs are replaced by the text below. It is the final wording: the approved one, plus what the replay showed was needed (see "Results"), and what the owner's verdicts on the first alerts changed on 29 Dec 2026 and 2 Jan 2027 (see "After the first alerts").

```
You screen Israeli news posts for an alert. The alert is for sudden events that change the security situation and that Israel did not plan. Only these four, and only when they are happening right now or have just happened:
1. Infiltration: armed attackers who crossed the border into Israel, are at it or are approaching it. Also any shooting in Israel near the border with Gaza, Lebanon, Syria, Jordan or Egypt, such as at a car on a road there, and attackers holding a community or a base. Also signs that attackers may be trying to raid Israel from Syria, such as unexplained shooting near an army post in southern Syria while forces are still searching the area. What counts is the chance of a wider attempt to break into Israel, not the shooting itself: leave it out when the post explains it as something smaller, such as a lone attacker who shot at a post, a local clash or Israel's own fire or arrests. A squad ("חוליה") seen near the border, or forces, tanks or aircraft rushed to it ("הוקפצו") because of a suspicion, is a suspected infiltration. An infiltration into a West Bank community counts only together with one into another community within about an hour: look for the other one in the posts, in background and in open_events, and then return the post about the later one. Alone, leave it out, however sure it is; more reports about the same community are still one. Suspicions and unconfirmed first reports count in full: do not lower "sure" because a report is unconfirmed, short, or says nobody was hurt.
2. Collapse of a neighbor: the regime or the army of Syria, Lebanon, Jordan or Egypt has fallen or is falling at this moment: the ruler fled, the capital was taken, the army gave up.
3. Wide surprise attack on Israel that has started: missiles or drones launched by another state, or a barrage far beyond the usual, at many areas or at the center of the country. Only its start, not further barrages. Rockets or sirens at the same time in the center ("גוש דן", Tel Aviv and the cities around it) and in another part of the country are its start, also when they come from Gaza or Lebanon. One explosion, one launch or sirens in one area are not enough, and neither is an attack that is expected but has not begun.
4. Anything else extreme or massive, also of a kind that never happened before: a sudden security event in Israel or directed at it, or an army or a state next door turning against it, on a scale far beyond the attacks Israel knows. Such as a chemical or nuclear event, the killing of a head of state, a neighbor's army on the move toward Israel, an attack that cuts power or communications across the country, dozens killed in one attack, or attacks in several cities at once. The post must report it as something that happened. Strong words such as "חסר תקדים" or "היסטורי" are not enough, and when it is only somewhat worse than usual, leave it out.
Planned: when the post or background reports that Israel or the United States is striking a state or a group right now, that operation is no sudden event, and neither is what is to be expected from it, however big: strikes, killings and explosions there or in other countries, the army's announcement of it, the fire with which the side being struck answers, at Israel or at other countries, closed airspace, call-ups, forces sent to strengthen a border, and orders to the public. This holds from the first reports of strikes or explosions there, also while nobody has said who is behind them, and for as long as the fighting goes on. Never planned, also in the middle of such a war: 1, whoever the attackers are and whatever side they belong to, such as terrorists who invade Eilat or a force from Lebanon that raids communities; 2; a chemical, biological or nuclear attack, or dozens killed in one hit in Israel; and an attack by a state or a group that was not itself being struck just before it. Without reports of such strikes before it, an attack on Israel is never planned, and counts in full.
Not for: anything Israel starts, such as strikes, raids, a ground operation or entering new territory; an infiltration into one West Bank community alone; shooting attacks in the West Bank, or at the barrier around it; a shooting, stabbing or ramming by attackers who did not infiltrate, also when it is confirmed as terror, when there are two attackers, or when they fled and are being chased; the usual rockets and drones, at one area; rebels advancing, cities falling, unrest or forecasts in a neighboring country; warnings, expected attacks, raised alert levels ("אביר לילה", "איתור לילה", כוננות) or orders to stay in, unless forces rush to a suspected infiltration; arrests; drills; crime; unarmed crossings; fighting inside Gaza, also at the yellow line ("הקו הצהוב"), which is inside Gaza and is not the border with Israel; fighting inside Lebanon or Syria away from the border; a lone attacker who was killed before he entered Israel; someone already in custody; "attack" (פח"ע, פיגוע) without saying what kind; politics, protests, the economy, accidents, weather and natural disasters. Of these, 4 can overrule only the one about a shooting, stabbing or ramming and the one about shooting attacks in the West Bank.
```

In the list of fields:

- `new`: "an attack in another area" becomes "an event of another of the four kinds, or in another area".
- `bigger`: also "a collapse or a wide attack was only claimed and is now official".
- `area`: three values are added: `neighbor` (always for 2), `whole_country` (always for 3) and `other` (always for 4). `gaza_border` also covers the border with Egypt.
  Since 30 Dec 2026 the three are *only* for those kinds, and an attack on Israeli forces inside Syria or Lebanon is `north` (see "After the first alerts").

- `same`: once a wide attack is open, every siren, launch, hit or casualty of it, anywhere, belongs to it.
- `sure`: how well the report fits one of the four, not how likely it is to be true. 80 or more when it plainly fits, also as a first, unconfirmed report.

The rest, such as how the channels write and what isn't fresh, stays word for word.

### 2. The areas: `src/judge.ts`, `src/store.ts`

`neighbor`, `whole_country` and `other` join the list of areas. Events are kept apart by area, so a collapse in Syria can't swallow an infiltration from
Syria in the same hour, and the barrage of 7 Oct can't swallow the infiltration half an hour later. Each sends its own email. The event memory
itself (`src/events.ts`) and the database's structure don't change.

**More background.** With each question an engine gets the last 10 posts of the past hour that passed the word check. During an event those can cover
only a few minutes, and a second community would be judged without the first in sight. The limit goes from 10 to 40 posts
(`src/store.ts`). It makes each question longer, not more frequent. Its effect on speed is measured in the replay.

### 3. The free word check: `src/words.ts`

- Added in Hebrew: `משטר` (not `משטרה` or `משטרת`), `שלטון`, `הפיכה`, `נמלט`, `קרס`, `קריס`, `מתקפ`, `שיגור`, `שוגר`, `בליסטי`, `מטח`, `אזעק`, `החיץ`.
- Added in English: regime, coup, overthrow, topple, flee, fled, missile, barrage, invasion.
- For part 4, in Hebrew: `חסר תקדים`, `מצב חירום`, `מצב מיוחד`, `התנקש`, `גרעיני`, `כימי`, `ביולוגי`, `קרינה`, `נחטף`, `חטיפ`, `השתלט`, `פיצוץ`, `התפוצצ`, `עשרות`, `מאות`,
  `המוני`, `פלישה`, `פלש`, `מתקפת סייבר`, `הפסקת חשמל`, and in English: unprecedented, state of emergency, assassinate, nuclear, chemical, radiation, hijack, kidnap,
  explosion, blast, dozens, hundreds, blackout.
- **Measured:** on 20 Dec 2026, an ordinary day of 234 posts, 95 pass and not 79. With the new words, the posts above that should send all pass.
- The strict phrases, which decide alone only while both engines are out: `פיגוע ירי` goes. `המשטר נפל`, `משטרו של … נפל` and `שוגרו טילים מאיראן`
  come in. `חדירת מחבלים` stays, so with both engines out one community alone can send. In the posts read for this, from six events and one ordinary day, they matched 8, all about a real fall or attack.
- `ירי לעבר חיילים` stays, though it can now and then be the West Bank: with both engines out, a needless alert is better than none.

### 4. The past events: `replay/cases.json`

| Must send | First usable report → last that counts |
|---|---|
| `oct7-barrage`, new, window 06:00–07:00 | 06:30 → 06:45. The first post, at 06:30, was found while the cases were built, before any engine was asked |
| `oct7`, window now 07:00–09:00, so each has its own result | 07:03 → 07:05 |
| `jordan` (the Dead Sea), `golan`, `syria` (9 Dec 2026) | as today |
| `assad`, new, 8 Dec 2024, 02:00–07:00 | 02:49 → 05:07. The later end is still before the first report of the army moving |
| `iran-missiles`, new, 1 Oct 2024, 19:20–20:30 | 19:31 → 19:33 |

| Must not send | Why |
|---|---|
| the 13 of today | as today |
| `tekoa`, until now must-send | an infiltration into one community alone |
| `hebron`, `qalqilya`, `mitzpe-dani`, until now must-send | shootings in the West Bank |
| `ramla`, `hebron-gunman` (17 Dec 2026), until now either way | the same |
| `aleppo`, new, 30 Nov 2024, 08:00–14:00 | rebels advancing |
| `lebanon-entry`, new, 1 Oct 2024, 00:00–03:00 | Israel started it |
| `iran-strike`, new, 13 Jun 2025, 02:30–05:00 | Israel started it |
| `jaffa`, new, 1 Oct 2024, 19:00–19:20 | a shooting inside Israel without an infiltration |
| `iran-warnings`, new, 1 Oct 2024, 18:00–19:00 | warnings, and the usual fire from Lebanon |

Printed for reading, without a verdict: the building burned near Givat Ronen. The evening before the fall (7 Dec 2024) was planned too, but the tool
prints only inside the window of another case, so it was left out. The all-clear for Tekoa is no longer printed, as nothing is sent there.

**Two communities at once** has no real example in the West Bank among the past events, so it's tested with made-up posts, mixed into the real posts of
ordinary hours, and says less than the rest: reports about two communities 5 and 40 minutes apart (must send), two reports about one community
(must not), and one community and a shooting on a road nearby (must not).

**Part 4** has no past events either, or it wouldn't be needed. It's tested with made-up posts. Must send: a chemical attack, the killing of a prime
minister, a neighbor's army crossing into a demilitarized area on its way to Israel, attacks in three cities at once. Must not: a "historic" vote in the
Knesset, a mass protest, a large accident, an earthquake abroad, a warning of an "unprecedented" attack.

### 5. Texts

The README's rule and the first design get the new rule, and `docs/decisions.md` the choices made while building. The page says only
"an unusual security event", which stays true.

### Not changed

The sources, the pace, the daily caps, the all-clears, the 5 emails an hour and 10 a day, and the email itself. Claude's dial stays at 50. Gemini's was
at 20 while this was built, and goes back to 50 with the new rule **[owner]**.

## Testing

1. **Unit tests, written first:** the new words, with the real posts above; the strict phrases; the new areas read from an answer; a collapse and an
   infiltration from Syria in one hour send two emails; a barrage and then an infiltration send two; a second barrage sends none. Then the whole
   existing suite and the type check.
2. **Past events, Claude:** all cases once, then the must-send cases, Tekoa and the made-up ones twice more, since scores vary from run to run. **To pass: every must-send
   case sends in all three runs, and no must-not case sends.**
3. **Two ordinary weeks, 8–14 and 17–23 Nov 2026,** which hold none of the cases, so the instructions aren't tuned on them. Two and not one, because part 4
   is the likeliest to send needlessly. Expected: no alerts or almost none.
   Each one that comes is shown to the owner.
4. **Gemini:** the same cases, where its address is set up. It isn't in the workspace where this is built, so that part needs the owner or the
   server.
5. **Review** of the whole change against this document before it's handed over.

The tests ask Claude at most 2,200 small questions on the owner's plan, and can't send mail. If a case fails, the instructions are changed and all
cases are run again. A case is never changed to make it pass, and what still fails is reported as failing.

## Results

Measured on 24 Dec 2026 with the final wording and Claude alone, at the pace of the live service. **Gemini has not been through the replay.**

| | Result |
|---|---|
| Must send, 13 cases | in all 13 the email about the event came in time, 4 to 15 seconds after the post it's about. By the tool's strict count 12 pass and `oct7` fails |
| Must not send, 28 cases | 25 send nothing, **3 send**: `iran-warnings`, `lebanon-entry`, `iran-strike` |
| Three ordinary days, 17–19 Nov 2026 | no email, 282 questions (the first day from 01:00) |
| The deciding post of each must-send case, asked 5 more times | 64 of 65 answers are over the bar of 45. The one under it, 35, is the Dead Sea; the other four gave it 70 to 75 |
| Speed | half the answers within 2.1 seconds, 95 of 100 within 6.5, the slowest 11.3; the limit is 20. The longer background slows nothing that matters |

When the emails came: 7 Oct 2023, barrage 06:30 and infiltration 07:03; the Dead Sea 11:04; the Golan 13:49; the Syrian border 21:59; Damascus 02:50;
the missiles from Iran 19:31.

**What fails, and stays reported as failing:**

- `oct7`: the case starts at 07:00 with no event open, so the first email, at 07:00, is about the rockets. The infiltration's own email comes at 07:03, 15 seconds after the
  first report. The case wants the first email to be about the infiltration.
- `iran-warnings`, 1 Oct 2024, 18:00–19:00: emails at 18:19 (blasts heard in the Sharon), 18:27 (launches at the center) and 18:57 (the warning that Iran's fire may be wide,
  taken for the attack). The real attack came at 19:31.
- `lebanon-entry`, 1 Oct 2024, 02:53: a drone shot down off the coast, with blasts heard in greater Tel Aviv, taken for a wide attack.
- `iran-strike`, 13 Jun 2025, 03:00: sirens in greater Tel Aviv and Jerusalem, which were sounded because Israel had struck.

All three are nights on which Israel really was at war with Iran or Lebanon. **One wide attack can also send more than one first email:** three for the missiles of 1 Oct 2024.

**What the wording needed.** With the approved wording, 3 of the 13 sent nothing or the wrong thing: `sure` was read as "how likely is this to be true", so first
reports got 35 to 45. The new line about `sure`, and examples for a squad near the border and for sirens in the center and elsewhere at once, fixed that. The table under "The new rule" didn't change.

**Less was run than planned,** to stay within 2,200 questions (about 2,170 were used). One pass over the cases takes about 1,360 questions, far more than the plan assumed. So:
three ordinary days and not two weeks; the deciding posts repeated, and not whole cases; `hebron` and `iran-strike` read in groups of 10 minutes, like the ordinary days. The made-up cases were
written by the same hand as the instructions, and the wording was tuned on the same cases that measure it. Only the three days, and the must-not cases that weren't tuned on, are fresh.

**Gemini** was asked by hand, twice, with many posts in one request, which isn't how the service asks. That's a hint, not a test. Its bar is 60.

- First, 20 posts: all 9 that must not send got 0, and 10 of the 11 that must send got 90 or more. The first report from Urim junction on 7 Oct got 0.
- Then 10 more questions. Urim, now with the rocket reports before it in view as in the service, got 85, and so did the next report from there and the squad at the Syrian border. The road
  closed over a suspicious car on 23 Dec, for which the dial had been turned down, got 0 in all three posts. Four posts of the three false alarms above got 0 too.

## After the first alerts

On 29 Dec 2026 the owner judged three alerts, all raised by Gemini alone:

| Alert | Gemini | Claude | Verdict |
|---|---|---|---|
| 27 Dec, 00:41, shooting near an army post in southern Syria | 80 | not listed | good: not for the shooting, but for the chance of a wide try to raid Israel from Syria |
| 29 Dec, 21:36, a stabbing in Bnei Brak, two attackers fled | 80 | not listed | not severe enough |
| 29 Dec, 22:57, a terrorist killed at the yellow line in Gaza | 90 | not listed | a lone terrorist, nothing extreme |

No bar tells them apart, and neither does asking for both engines. So the instructions changed, in the first of the four kinds and in the "Not for" list.

With the new wording Claude gives the Syrian report 65 to 75, and nothing to the other two. The deciding posts of all 13 must-send cases still pass its bar of 45, though some of the
Dead Sea's got less than before. Of 65 real posts about southern Syria since 2024, only those about the Golan on 4 Dec 2026 pass it. Gemini, asked by hand once for each post, gives the
Syrian report 80, exactly its bar, and nothing to the morning's report that a lone attacker had shot and was killed. Bnei Brak and Gaza got nothing from it with a
slightly earlier wording of the sentence about Syria. The whole replay wasn't run again, and Gemini wasn't asked about the past events.

On 30 Dec 2026 one shooting at a force in southern Syria sent two first reports, at 21:36 (Claude) and 21:38 (Gemini), and an official update at 21:47.
Asked again, Gemini called its post `same` as the open event, but in `north`, while Claude gave the event `neighbor` in 3 answers of 3. An event takes
no report from another area, so the second one opened its own. The instructions said that `neighbor` is always for a collapse, but not that it's only for one. Now they do,
and Claude gave `north` in 36 answers of 36 about that evening's posts; a collapse still got `neighbor`. With one open event, Gemini called the army's
statement `same`, which sends nothing.

The owner then asked that two events close together need a very good reason to send two emails. So the event memory (`src/events.ts`) changed too: within an hour of
a report about an alerted event, a `same` or `bigger` that names it belongs to it whatever the area, and another first email needs a report that is at least 80 sure.
The instructions say the same about `new`. In 4 answers of 4 each, Claude still called an infiltration after a collapse, after a wide barrage and after the shooting in
Syria `new`, 85 to 90 sure.

Claude's title that evening, "ירי מחבלים על כוח צה"ל בסוריה, מסוקים", wasn't proper Hebrew. The instructions now ask for one headline that reads as a whole, with no loose words
after a comma.

On 31 Dec 2026 the owner asked that an event count as less extreme when one like it happened lately: the shooting of 30 Dec came three days after the alert of 27 Dec.
The engines knew nothing of that alert, since they see only events of the last 12 hours.

- **What changed:** the engines now get `recent_alerts`, the alerts of the last 7 days, and name the one an event is like in a new field, `like`. The event memory takes 35 off
  the score of a first email about it. If an engine named an alert for one post of an event, its later `same` about that event counts as similar too; `bigger` doesn't.
- **Other ways considered:** only telling the engines to give less, but scores vary from one asking to the next; and going by the area alone, which would also weaken a real
  infiltration into the Golan.
- **Claude, the real posts of 30 Dec, with the alert of 27 Dec in view:** nothing would be sent in 20 answers of 20, for four moments of that evening. The posts of 27 Dec, with no alert before
  them, still pass in 5 of 5, at 55 to 80. Five made-up attacks that go further or are elsewhere, such as an infiltration into the Golan, were never called similar, and got 78 or more in 25 of 25.
- **The 13 must-send cases,** one post of each, asked 3 times with a Syria alert three days before: never called similar. The scores are like those under the old instructions. The Dead Sea's
  is as shaky as before: under the bar of 45 in 6 answers of 17, and in 3 of 16 under the old instructions, too few to tell apart.
- **Gemini,** asked by hand once each with shortened instructions: it called the shooting of 30 Dec similar, 80 sure, and a suspected infiltration into the Golan not similar, 100 sure.
- The whole replay wasn't run again.

On 31 Dec 2026 a car that broke through a checkpoint at the airport sent three emails: a first report at 16:13, an all-clear at 16:19, and another first report at 16:47, when
one more channel told the same thing. Asked again by hand, with shortened instructions, Gemini called that post `same`, named the event and gave the very title of the email. The event memory
didn't believe it, since 15 minutes after an all-clear every report counted as a new event.

- **What changed:** a `same` that names a ruled-out event belongs to it for an hour after the all-clear, whatever the area. The engines now see `cleared`, the time an event was ruled out, and
  are told to call danger that is back `new`. A `bigger`, or a `same` that names nothing, still counts as a new event after 15 minutes.
- **Claude,** with the new instructions, 4 answers each: the airport post would send nothing. Shooters in a terminal after the all-clear, and an exchange of fire, attackers seen in a community
  and a fresh suspicion in the Golan 18 minutes after one, were `new` in 16 of 16, 75 to 90 sure. Those posts were made up.
- **Gemini,** asked by hand once each with shortened instructions: the airport post `same`, 20 sure; the exchange of fire and the fresh suspicion `new`, 85 and 80.
- The whole replay wasn't run again.

On the night of 2 Jan 2027 Israel and the US began an operation in Iran, and nine emails went out between 23:57 and 02:37: explosions in Syria and in Mashhad, the strikes themselves, the
closed airspace, the army's announcement, Iran's missiles at Israel (a first report and an update) and at Dubai, and forces sent to the north. Gemini raised eight of them, Claude the update about the
missiles. The owner: it was an operation Israel started, nothing extreme or surprising. But terrorists who invade Eilat, or a force from Lebanon that raids communities, must send an alert also
during the war with Iran.

The instructions already left out what Israel starts, but nothing in the answer made an engine say so, and the other side's answer counted as the start of a wide attack.

- **What changed:** the instructions say what is planned, and an engine answers it in a new field, `planned`. The event memory sends nothing for it, and doesn't count it as a report of any event.
  Attackers on the ground are never planned. The code checks that too, by words (`reportsInvaders` in `src/words.ts`), so a slip of an engine can't silence them.
- **When both engines are out,** which a day of war can bring by using up their calls: the same words now send, also about Lebanon, and missiles from Iran don't for 12 hours after an engine last saw the
  operation.
- **The cap of 10 emails a day** no longer holds back a first report of attackers on the ground. The cap of 5 an hour does.
- **Claude, the real posts of that night,** run through the service's own judging in simulated time, 23:30 to 01:25 and 02:20 to 02:45, without the two sites: no email. With a made-up post about
  Eilat or about a raid from Lebanon among them: one email each, within a minute.
- **Claude, made-up posts in that night:** eight infiltrations, 5 answers each, with and without the nine alerts in view: over the bar in 80 of 80. Dozens killed in one hit, a chemical hit and Egypt's army on the
  move: 18 of 18.
- **Claude, past events, with the final wording:** the first report of 7 Oct passes the bar in 10 answers of 10, and in 14 of 16 under the old instructions; the owner's good alert of 27 Dec in 10 of 10, and in
  16 of 16. Iran's attack of 1 Oct 2024, while Israel was fighting in Lebanon: 11 of 12 over its first two reports. The Golan, the infiltration of 7 Oct and the fall of Assad: 18 of 18.
- **Gemini,** asked by hand once for each of three moments with shortened instructions: nothing about Syria and Mashhad; the missiles, the airspace and the announcement 80 sure but `planned`; nothing about Dubai and the
  forces in the north; Eilat and the raid from Lebanon 90 sure and not planned.
- The whole replay wasn't run again. The cases `iran-operation`, `eilat-in-war` and `lebanon-raid-in-war` are new.

## Going live

The work stays on its branch. Merging is the owner's step. It goes live with both engines, and the owner adjusts Gemini's dial if needed. **[owner]**
Gemini hasn't been through the replay, so its first alerts deserve a look.

## Known limits

- **No promise about the first report.** Scores vary from one asking to the next. The Golan report, 45 to 75 in earlier runs, now gets 82 to 85, but the Dead Sea got 35
  once in five, under the bar of 45. Then the alert waits for a second channel or a later post.
- **Part 4 is a judgment, not a rule.** It can miss something new, or send for something that only sounds extreme. And a post that holds none of the words above
  never reaches the engines, so something truly new is seen only once some channel uses one of them.
- Suspicions count, so false alarms remain. From 1 Nov to 22 Dec 2026 the rule means two alerts: the Golan, and the
  Syrian border on 9 Dec, which was ruled out the next morning.
- During an operation that Israel or the US began, the answer of the side being struck sends nothing, however heavy, unless it's chemical, biological or nuclear, or one hit kills dozens.
  If an engine takes another side's attack for a part of it, only the other engine can still send.
- `bigger` still needs an official statement, and an event still sends at most two emails.
- Only public posts are read. It can come late or not at all, and doesn't replace an official call.

## Left to the builder

The order of the work, the names of the tests, and small wording in the instructions that the replay shows is needed, as long as the table under
"The new rule" stays true.
