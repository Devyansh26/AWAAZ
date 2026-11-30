# Audit (Phase 0)

Snapshot of the code **before** the reliability work. Findings come from reading the code and
running the suites; no device was attached, so anything marked *(device)* is inferred from
Android behaviour and needs confirming on a phone.

## Baseline

| Check | Result |
| --- | --- |
| `npm run check` | pass: typecheck, lint, 98 Jest tests in 6 suites |
| `gradlew test` | pass: 49 JUnit tests (14 AppMatcher, 11 DoublePress, 19 SnapshotBuilder, 5 AwaazLog) |

Run with Node 22.23, JDK 25 and `ANDROID_HOME=~/Android/Sdk` (no `local.properties`).
`android/gradlew` is committed without its executable bit, and `npm run build:debug` calls
`gradlew.bat`. `package.json`, `package-lock.json`, `babel.config.js` and `.gitignore` already
had uncommitted edits before this audit; they were left alone.

## Built vs. documented

README says Milestone 2 of 8. Reading the code: milestones 1-5 and 7's trigger are present;
6 is present except cloud STT; 7's Bluetooth routing and 8's vision fallback are not. DECISIONS
("3-8 built in one pass") is closer to the truth than README, but overstates those three.

## Run path

| Stage | State |
| --- | --- |
| Trigger | Delivered only as a JS event. Dropped if no JS runtime is alive (reboot, process kill), and the listener is tied to the React root |
| `startRun` | Works; overlay before service |
| Headless task | Works; no guard against two concurrent runs |
| Listen | Works; `stopListening` asks for a result instead of cancelling, so the next listen can be BUSY |
| Plan | Works; one malformed reply kills the run |
| Act | See below |
| Confirm | Tap only. Ignores Stop, so a Stop during the card waits up to two minutes |
| Speak | `speak` resolves before speech ends, so the service can be torn down mid-sentence |
| Record | Works |

## Findings, by priority

### P0: blocks every run, or commits something unconfirmed

1. **Every run started from Home fails.** Awaaz is in its own blocklist and the loop checks the
   foreground package before the model acts, so "Or type it" stops at the first step.
2. **`type_text(submit)` bypasses staging.** It presses the IME action, which is Send in many
   chat apps. SafetyPolicy only checks clicks.
3. **Commit can act in the wrong app or screen.** `commit()` taps a label match on whatever is in
   front, ignores the staged package, matches loosely, and skips the blocklist.
4. **"Call" is not a commit word**, and dialer rows place calls without a button.
5. **Unlabelled wrappers evade label checks**: a clickable row whose child says "Send" has no
   label of its own. Icon buttons known only by resource id evade it too.
6. **Swipe is never checked**, so slide-to-confirm controls are reachable.
7. **Malformed replies loop forever**: `lastError` is cleared before the check that uses it, and
   bad replies do not count as steps.
8. **Both token caps are sent**, which OpenAI-compatible reasoning deployments reject with 400.
   `temperature` can be rejected the same way.

### P1: blocks the scenarios

9. `ask_user` ends the run; there is no way to answer "which Rahul?".
10. No way to reach torch, volume or Quick Settings with the current tools.
11. No verification: `goal_done` is taken on trust.
12. No stale-snapshot retry, app-launch wait, loading wait or interruption handling.
13. Opening an overlay to TalkBack touch can make Awaaz the active window, which then reads as a
    blocked app *(device)*.
14. `finish` ends the run even with sub-goals still pending.
15. `request_screenshot` claims a screenshot is attached; none is captured.
16. `confirmEveryStep` is never read, so the mode acts freely.
17. No check that a voice exists for the reply language; an unsupported language is read by the
    wrong voice.

### P2: accessibility and trigger

18. Raw errors reach the user: the red toast is `console.error` via LogBox.
19. No voice confirmation, no spoken progress, no spoken stop.
20. Overlay text is 13sp, Stop and Confirm are unlabelled TextViews, nothing is announced.
21. Settings inputs are unlabelled, chips have no selected state, buttons are 44dp.
22. Volume trigger consumes key-up but not key-down, which can leave the key stuck *(device)*;
    three presses must fit in one 400 ms window.
23. Home's key warning and Stop state are read once and go stale.

### P3: unwired or cosmetic

24. Cloud STT and Bluetooth mic: settings exist, no implementation.
25. The final transcript is logged verbatim; text aimed at a password field is written to history.

## Azure client

`POST {base}/chat/completions` with the deployment as `model`: correct. Header: tries `Bearer`
first, then `api-key`; required order is `api-key` first. 401, 404 and 429 map to clear errors.
Defects: `Retry-After` is documented but never read; the timeout covers headers only, so a
stalled body hangs; `finish_reason: length` is reported as "no tool support"; Test connection
makes one call and cannot tell reachability, tools and vision apart.
