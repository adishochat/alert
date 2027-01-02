# Decisions made while building

The [design](superpowers/specs/2026-12-22-alert-design.md) says what the service does. These are the choices it left open, made without asking the
owner first. Each says what it costs if it turns out wrong, so it can be changed.

## When an email goes out

| Decision | Why | If it's wrong |
|---|---|---|
| "New attack" from an engine, on a post that already belongs to an event, or in the same area within the hour, joins that event | one official post, or one attack, would send two emails | an update may be missing |
| A sure "new attack" can leave an event that the other engine chose | the first plan lost real alerts there | now and then a second email about one attack |
| An event of unknown area takes in reports from elsewhere for 10 minutes, not an hour | it would swallow a different attack | a second email |
| After an all-clear, repeats stay silent for 15 minutes, and for an hour when an engine says `same` and names the event, whatever the area; an explicit "new" goes out at once. The engines see when an event was ruled out, and call danger that is back `new` | on 30 Nov a channel repeated the shooting 3 minutes after the all-clear; on 31 Dec 2026 another told of the car at the airport 28 minutes after it, and a third email went out, which the owner found needless | an attack in that hour waits until an engine calls it new. `REPEATS_MS` and `NAMED_REPEATS_MS` in `src/events.ts` |
| An event that was closed before any email counts as not there | one channel's wrong "it's over" must not hide the other engine's strong report | a false alarm may still go out |
| One silent case stays: both engines take a new attack in the same area for the old one | every further rule adds second emails | an attack without an email; the replay counts these |
| Time limits go by the time of the post, not of the answer | Gemini can take 45 seconds | none known |
| The strict phrases stay silent for an hour after the last post about an event, not for as long as it's open | an attack in the morning must not switch off the last safety net for the evening | at most an email an hour while both engines are out |
| Sources with the same name are one channel | ynet's channel and its site confirmed each other | an all-clear needs a truly different channel |

## The engines

| Decision | Why | If it's wrong |
|---|---|---|
| A call counts from its start, also when it's cut off | a service that crashes in a loop would have no cap | a few calls a day count without an answer |
| Calls refused for the sign-in or a limit don't count | they use nothing, and would keep an engine off after it's repaired | none known |
| Batches cover at most 10 minutes of posts | in longer ones first reports were taken for old news | a few more calls after an outage |
| While an event is open, each engine is asked every 30 seconds, not every 60 | with 60, a second attack elsewhere took over a minute in 6 of 40 simulated runs; with 30 in none | in a steady flow of posts the slow-down after 250 calls comes after about 2 hours, not 4, and from then on a post without a strict phrase can wait 5 minutes; on a big day the daily cap comes about half an hour sooner; `openEventGapSeconds` in `config/judge.json` |
| Gemini may write up to 4,000 tokens, not 2,000 | a cut-off answer is lost whole | none known |
| Posts over an hour old aren't shown to the engines | simpler; matters only for two hours after a start | less background then |
| Gemini's middle is 80, so at dial 50 it must be 80 sure, which the instructions call "plainly fits". It was 60 until 26 Dec | the owner asked to raise it after Gemini alone sent "בן 10 נפצע קשה מירי בגליל" on 26 Dec, a shooting with no sign of the border or of attackers. Under the new rule Gemini gave first reports of infiltrations 85 to 95 | a real event that Gemini alone gives 60 to 79 sends no email from it; Claude's bar is unchanged. Before that, at 60, needless alerts came from Gemini alone, as on 26 Dec and over the suspicious car of 23 Dec, which it gave 80 under the old rule |
| `sure` is how well a report fits the rule, not how likely it is to be true | else first reports got 35 to 45, under Claude's bar of 45, and the start of 7 Oct sent nothing | a false first report sends an alert |
| Signs of a raid from Syria count, such as unexplained shooting near an army post there; a lone attacker killed before he entered Israel, the yellow line in Gaza, and a stabbing whose attackers fled don't | the owner's verdicts on the alerts of 27 and 29 Dec 2026 | an attacker killed right at the border sends nothing if the first report comes after it; more first reports from southern Syria send. Gemini gave the Syrian report exactly its bar, so it can miss the next one |
| Rockets or sirens in the center and in another area at once count as the start of a wide attack | the first post of 7 Oct, at 06:30, says only that | on a night of war it could send too early, as on 13 Jun 2025 after Israel's own strike. Since 2 Jan 2027 that is `planned` |
| The engines see up to 40 earlier posts of the last hour, not 10 | the first of two communities must still be in sight | longer questions |
| A collapse next door, a wide attack and "anything else" have areas of their own | in the same area within the hour they would swallow an infiltration, or be swallowed | a second email about one attack |
| An attack on Israeli forces inside Syria or Lebanon is in the area `north`, never `neighbor` | on 30 Dec 2026 the engines gave one shooting different areas, and it sent two first reports | a shooting there and an infiltration in the Golan within the hour count as one event |
| Within an hour of a report about an alerted event, another first email needs a very good reason: an engine calls it `new`, or part of an event that sent nothing, and is at least 80 sure. A `same` or `bigger` that names the alerted event belongs to it, whatever the area. Not after an all-clear, and the strict phrases keep their own quiet hour | the owner's request, on 30 Dec 2026, after one shooting sent two first reports | a second attack within the hour that gets 45 to 79 from Claude, or that both engines take for the first one, sends no alert unless a surer report follows |
| An event like an alert of the last 7 days loses 35 points. The engine names the alert it's like: same kind, same area, no bigger. The code checks the area and takes off the points; what stays under the bar sends nothing, also with a second channel. An alert that was ruled out or never went out doesn't count, and an engine that sees no likeness still sends alone | the owner's request, on 31 Dec 2026, after a second shooting at forces in southern Syria in three days; the owner chose the week and the 35 | for a week, Gemini alone can't send about a similar event, since even 100 becomes 65; Claude needs 80. A second event that is worse than the first reports say waits for a report that says so. `LIKE_MS` and `LIKE_LOWERS` in `src/events.ts` |
| What comes of an operation that Israel or the US began sends nothing, also the missiles that the side being struck sends back. An engine says so in `planned`. Attackers on the ground, a chemical or nuclear attack, dozens killed in one hit and an attack by another side still send | the owner's verdict on the nine emails of 2 Jan 2027, and the owner's request that an invasion during the war with Iran does send | nobody hears from this service that Iran answers, only from the Home Front Command; an engine that wrongly says `planned` about something other than attackers on the ground silences itself, and only the other one can send |
| Attackers on the ground, found by words in the post, can't be called planned, don't count toward the 10 emails a day, and are strict phrases, also about Lebanon | on a day of war the emails or the engines' calls may be used up before they come in | up to 5 emails an hour on such a day; in 9,000 real posts the words matched 5 that the old phrases didn't, 2 of them on the morning of 7 Oct |
| `שוגרו טילים מאיראן` doesn't send by words for 12 hours after an engine last saw an operation | with both engines out, it would send about the answer to it | in those hours, with both engines out, a new kind of attack from Iran needs another phrase |
| `פיגוע ירי` is no longer a strict phrase; a fallen regime and missiles from Iran are | shootings alone no longer count | with both engines out, a shooting that is an infiltration needs another phrase to send |
| A dial's middle under 10 is refused | the dial would work backwards | none known |
| From the second failed try in a row to load older pages, what was loaded is used | a busy channel would be blind during an attack | a gap in older posts |

## The email and sending it

| Decision | Why | If it's wrong |
|---|---|---|
| The second email is labelled "עדכון ממקור רשמי" | only an official statement triggers it, so "confirmed by another source" wasn't true | wording |
| No email says that another may follow, or that it's automatic and not an official warning | the owner's choice, on 29 Dec 2026 | a reader may not know that this is no official system; a first report still says "דיווח ראשוני, לא מאומת", and the README says the rest |
| The email names the engines whose reports sent it | the owner turns the dials by it | one line to change |
| Addresses inside a post are taken out; phone numbers stay | the email should link only to the original report | an address is missing that the original shows |
| Email headings have their own limit of 50 characters | all-clears were cut | a slightly longer heading |
| A draft that still says "draft" 13 seconds after the send was asked is sent again | the other way loses the alert | one duplicate in a rare failure. To try on the trial list: does Resend refuse to send one broadcast twice? |
| Emails go one at a time; new ones before those being tried again | simple, and never twice | a new alert may wait up to 20 seconds |

## Health and notices

| Decision | Why | If it's wrong |
|---|---|---|
| At most one notice per problem in 3 hours; for a single source only after it worked for a day | few emails, as the owner asked | a notice comes late |
| Every lost alert has its own notice | each is a different attack | up to 10 a day |
| "Refused" is two refusals in a row | one can mean "already sent" | the notice comes a few seconds later |
| `/health` is bad when an alert or a notice is stuck for 5 minutes | the outside monitor is the only way out that doesn't need Resend | a monitor email during a short outage of Resend |
| `/health` is bad after 4 hours without a fresh post | the longest real gap was 126 minutes | a false notice on a very quiet day, and surely on Yom Kippur |
| A failing database makes the service unhealthy | alerts can be lost | none known |
| A second copy of the program ends before it sends anything | it could send an alert twice | none known |

## The sign-up page

| Decision | Why | If it's wrong |
|---|---|---|
| Sign-up closes at 990 contacts, counted over the whole Resend account | over 1,000 Resend refuses every broadcast, so nobody would get alerts | up to 10 people fewer |
| When the count can't be read, the last known one stands; with none, sign-up goes on | a short outage of Resend would close the page | the list could pass the limit, only if Resend can't be read for long |
| A slow Resend gives "something went wrong" after 6 seconds, and the work goes on | the web server cuts a request off after 10 | someone presses twice; nobody is added twice |
| No limit on sign-ups from one IP address | the owner's choice: people in one office or on one mobile network share an address | one person can use up the day's 80 confirmation emails, and sign-up closes until the next day |
| Without an answer from Cloudflare nobody can sign up | else breaking the check would open the page to programs | no sign-up while Cloudflare is down |
| Whoever enters an address that is on the list is told so, after Cloudflare's check | the owner's choice: a second confirmation email was confusing | anyone can find out, one address at a time, whether it gets the alerts |
| When Resend can't say within 3 seconds whether an address is on the list, the link is sent | an outage must not stop sign-up, and nobody is added twice | someone on the list gets a needless confirmation email |
| The fourth email to one address in a day isn't sent, and the page doesn't say so | saying so would tell strangers that someone is signing that address up | someone waits for a mail that doesn't come |
| The page says something about the system only while it's down | the owner's choice; someone who signs up then must know that no alerts are sent | nobody sees on the page that all is well |
| The list of last alerts fills itself from the database: first emails that went out, not updates or all-clears | a fixed list under "last alerts" would soon be untrue | an alert that was ruled out later still stands there as unconfirmed |
| The two cases from before the service ran are the last two that the new rule sends for: the Syrian border on 9 Dec and the Golan on 4 Dec 2026. Claude alone sent both in the replay; Gemini wasn't part of it. They replaced Tubas and Mitzpe Dani, which the new rule leaves out | the owner asked for the last real cases the system would have alerted about, and after the new rule was merged, to update the list | the page shows them among the alerts, though nobody got an email about them; they go once three were sent. The days between them and 24 Dec weren't all replayed, only read for reports that fit the rule |
| The list shows only alerts sent since the new rule was merged, on 24 Dec 2026 at 23:52 | the owner's choice: the two emails sent before then, about a shooting in the north and a suspicious car, followed the old rule | two real emails aren't on the page, and until new ones are sent it lists only two cases; `NEW_RULE_SINCE` in `src/web/page.ts` |
| The page follows the device's light or dark mode; a button changes it, and the choice is kept only while it differs from the device | as in the dashboard | the choice isn't shared with shochat.app, as each address stores its own |
| A check that asks the person for something has no time limit; without such a question the form goes after 10 seconds | 10 seconds are too few with a keyboard or a screen reader | none known |
| Without `ACCESSIBILITY_EMAIL` the service starts, and the statement shows only GitHub | a missing address on a page must not stop the alerts | people without a GitHub account can't report |
| The statement says that no screen reader was tried yet | it was so on 23 Dec 2026 | change it, and its date, once one was |

## The replay

| Decision | Why | If it's wrong |
|---|---|---|
| Reports within three minutes of the first count as the first | decided before any engine was asked | a case passes with an email up to 3 minutes later |
| A case that hangs on late or unreadable answers is "not proven" | nothing may look better than it was | a case needs a second run |
| Such questions may be asked again, but a fail stays a fail | asking again until the result pleases proves nothing | one unlucky answer keeps a case failed until the instructions change |
| The long run may have 1 doubtful answer in 100 | the live service has some too | up to 37 of 3,700 could hide something; the number is printed |

## Known limits and small things left

- On a day with 60 or more posts an hour from morning to night, both engines reach their cap in the evening. From then on only the strict phrases send, at
  most once an hour, and maybe again about the same attack. The owner gets a notice about each cap.
- While both engines are out, a second attack elsewhere within the hour waits up to that hour.
- One channel that stands still isn't noticed while others go on. The 4 hours without fresh posts begin again at each start.
- With restarts more than once an hour, a dead source isn't reported; within a day of one another, a source's old notice stays open.
- A notice about Resend that gets out late may describe a problem that is over.
- After Resend is repaired, `/health` can stay bad for up to an hour. A restart checks at once.
- If Resend refuses a send that did go out and is also slow to show it, a needless notice comes. The alert still goes out once.
- An unsent notice in a database from before 23 Dec 2026 can keep `/health` bad. Start the trial with a new database.
- `npm run test-alert`: when a broadcast was canceled, one line says two things; its 2-minute limit and a failed first count have no test.
- After the clock is set back, one kind of log line may stay silent for up to 70 minutes.
- Posts with only a picture cost a few extra requests. Some channels' "N comments" line stays at the end of a post.
- An `<` inside a quoted attribute of a page would leave a scrap of text; not seen on real pages. A cut inside a very long emoji can end on an
  invisible joiner.
- Tests: one in `store.test.ts` asserts nothing; some reach into the database directly; SQLite prints a warning.
- `scripts/server-check.sh` lets a few oddly named variables of the service through. Harmless.
