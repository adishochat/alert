# A new rule for the engine: design

Date: 24 Dec 2026 · Status: **waiting for the owner's approval. Nothing is built.**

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

The first two paragraphs are replaced by:

```
You screen Israeli news posts for an alert. The alert is for sudden events that change the security situation and that Israel did not plan. Only these four, and only when they are happening right now or have just happened:
1. Infiltration: armed attackers who crossed the border into Israel, are at it or are approaching it. Also shooting in Israel near the border with Gaza, Lebanon, Syria, Jordan or Egypt, and attackers holding a community or a base. An infiltration into a West Bank community counts only together with one into another community within about an hour: look for the other one in the posts, in background and in open_events, and then return the post about the later one. Alone, leave it out, however sure it is; more reports about the same community are still one. Suspicions and unconfirmed first reports count in full: do not lower "sure" because a report is unconfirmed, short, or says nobody was hurt.
2. Collapse of a neighbor: the regime or the army of Syria, Lebanon, Jordan or Egypt has fallen or is falling at this moment: the ruler fled, the capital was taken, the army gave up.
3. Wide surprise attack on Israel that has started: missiles or drones launched by another state, or a barrage far beyond the usual, at many areas or at the center of the country. Only its start, not further barrages.
4. Anything else extreme or massive, also of a kind that never happened before: a sudden security event in Israel or directed at it, or an army or a state next door turning against it, on a scale far beyond the attacks Israel knows. Such as a chemical or nuclear event, the killing of a head of state, a neighbor's army on the move toward Israel, an attack that cuts power or communications across the country, dozens killed in one attack, or attacks in several cities at once. The post must report it as something that happened. Strong words such as "חסר תקדים" or "היסטורי" are not enough, and when it is only somewhat worse than usual, leave it out.
Not for: anything Israel starts, such as strikes, raids, a ground operation or entering new territory; an infiltration into one West Bank community alone; shooting attacks in the West Bank, or at the barrier around it; a shooting, stabbing or ramming by attackers who did not infiltrate; the usual rockets and drones; rebels advancing, cities falling, unrest or forecasts in a neighboring country; warnings, expected attacks, raised alert levels ("אביר לילה", "איתור לילה", כוננות) or orders to stay in, unless forces rush to a suspected infiltration; arrests; drills; crime; unarmed crossings; fighting inside Gaza, Lebanon or Syria away from the border; someone already in custody; "attack" (פח"ע, פיגוע) without saying what kind; politics, protests, the economy, accidents, weather and natural disasters. Of these, 4 can overrule only the one about a shooting, stabbing or ramming and the one about shooting attacks in the West Bank.
```

In the list of fields:

- `new`: "an attack in another area" becomes "an event of another of the four kinds, or in another area".
- `bigger`: also "a collapse or a wide attack was only claimed and is now official".
- `area`: three values are added: `neighbor` (always for 2), `whole_country` (always for 3) and `other` (always for 4). `gaza_border` also covers the border with Egypt.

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
| `oct7-barrage`, new, window 06:00–07:00 | 06:33 → 06:45 |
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

Printed for reading, without a verdict: the evening before the fall (7 Dec 2024, 17:00–23:30), when armed men also attacked a UN post at the
Golan border, and the building burned near Givat Ronen. The all-clear for Tekoa is no longer printed, as nothing is sent there.

**Two communities at once** has no real example in the West Bank among the past events, so it's tested with made-up posts and says less than the rest: Tekoa's real
posts, with a report about a second community 5 and 40 minutes later (must send), a second report about Tekoa itself (must not), and a shooting on
a road nearby (must not).

**Part 4** has no past events either, or it wouldn't be needed. It's tested with made-up posts. Must send: a chemical attack, the killing of a prime
minister, a neighbor's army crossing into a demilitarized area on its way to Israel, attacks in three cities at once. Must not: a "historic" vote in the
Knesset, a mass protest, a large accident, an earthquake abroad, a warning of an "unprecedented" attack.

### 5. Texts

The README's rule and the first design get the new rule, and `docs/decisions.md` the choices made while building. The page says only
"an unusual security event", which stays true.

### Not changed

The sources, the pace, the daily caps, the all-clears, the 5 emails an hour and 10 a day, and the email itself. The dials stay at Claude 50 and Gemini
20 until the replay's numbers say otherwise; a change to them is brought to the owner first.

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

## Going live

The work stays on its branch. Merging is the owner's step. Until Gemini has passed too, going live means either waiting or setting its dial to 0 and
running on Claude alone. **[call]**

## Known limits

- **No promise about the first report.** Claude gave the same Golan report 45 to 75 in earlier runs, with the bar at 45. The new
  instructions aim to raise it; the replay shows whether they do.
- **Part 4 is a judgment, not a rule.** It can miss something new, or send for something that only sounds extreme. And a post that holds none of the words above
  never reaches the engines, so something truly new is seen only once some channel uses one of them.
- Suspicions count, so false alarms remain. From 1 Nov to 22 Dec 2026 the rule means two alerts: the Golan, and the
  Syrian border on 9 Dec, which was ruled out the next morning.
- When Israel strikes a state and that state answers, the answer can send one alert, although Israel's strike didn't.
- `bigger` still needs an official statement, and an event still sends at most two emails.
- Only public posts are read. It can come late or not at all, and doesn't replace an official call.

## Left to the builder

The order of the work, the names of the tests, and small wording in the instructions that the replay shows is needed, as long as the table under
"The new rule" stays true.
