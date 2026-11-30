# Testing Awaaz

Awaaz drives *other people's apps*, so most of what matters cannot be caught by unit
tests. This document covers both: the automated suites, and the layered manual plan for
checking the real thing on a real phone.

Sections marked **(Milestone N)** describe tests for behaviour that lands in that
milestone. Everything unmarked works today.

---

## 1. Device setup

Awaaz needs a physical Android device (API 26+). An emulator can host the UI, but the apps
worth operating — ride-hailing, messaging — are not on one.

### Connect

1. On the phone: **Settings → About phone → tap Build number seven times**, then
   **Settings → System → Developer options → USB debugging**.
2. `adb devices` should list it. Accept the RSA prompt on the phone.

### Install and run

```bash
npm install
npm start                      # Metro, leave running in its own terminal
npm run android                # builds, installs and launches the debug build
```

If Metro cannot be reached from the device (red screen, "Unable to load script"):

```bash
adb reverse tcp:8081 tcp:8081
```

To install a pre-built APK instead:

```bash
cd android && sh gradlew assembleDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

### Enable the accessibility service

**Settings → Accessibility → Installed apps / Downloaded apps → Awaaz → On.**

The Home screen's Accessibility pill turns green within a second of the service binding —
if it stays amber while the toggle is on, the service was enabled but not bound; toggle it
off and on again.

### The Android 13+ restricted-settings step

On Android 13 and newer, a side-loaded app (anything installed from a file or over `adb`
rather than from a store) has its accessibility toggle **greyed out**. This is not a bug:

1. **Settings → Apps → Awaaz** (Onboarding has an "Open Awaaz app info" link for this).
2. Tap the **⋮** menu, top right.
3. **Allow restricted settings**.
4. Return to **Accessibility** — the toggle is now enabled.

### OEM power management

Xiaomi/Redmi/POCO (MIUI/HyperOS), Oppo/Realme (ColorOS), Vivo (Funtouch) and Samsung
(One UI) all kill background work aggressively, which will cut a long run short:

| OEM | What to turn on |
| --- | --- |
| Xiaomi / Redmi / POCO | Settings → Apps → Awaaz → **Autostart** on; Battery saver → **No restrictions** |
| Oppo / Realme | Settings → Battery → Awaaz → **Allow background activity**; App list → Awaaz → **Allow auto-launch** |
| Vivo | Settings → Battery → Background power consumption → Awaaz → **Allow**; iManager → **Autostart** |
| Samsung | Settings → Battery → Background usage limits → remove Awaaz from **Sleeping apps** / **Deep sleeping apps** |
| Any | Onboarding's "Ignore battery optimisation" row, which deep-links to the system dialog |

The Onboarding screen names the detected manufacturer and flags the OEMs that need
autostart.

---

## 2. Layered test plan

Work outward: each layer assumes the one before it passes. When something breaks, drop a
layer rather than guessing.

### (A) Text commands only — **(Milestone 4)**

The text command box on Home runs a task without involving speech. This isolates the
planner, the agent loop and the action executor from STT, which is where most of the noise
comes from. Do all first-time debugging of a new task here.

### (B) Snapshot inspection

What the agent "sees" is the single most useful thing to look at when it misbehaves.

- **In-app:** Home → **Read current screen** shows the package, screen hint and node
  counts for the window in front. **Home → Open Debug screen** is the real tool: it shows
  every node Awaaz would hand the LLM — id, text, description, hint, resource id, flags and
  bounds — or the raw JSON, with a Copy button. Use its **In 3s** delayed capture, then
  switch to the app you want to inspect; reading Awaaz's own screen tells you nothing.

  What to look for: the control you expect the agent to tap must be listed, and it must
  carry `click` or `edit`. A node that is present but flagged `read-only` is one the agent
  can see and not use — usually the tappable thing is an ancestor, which the reader keeps.
  A password field must appear as `password` with **content withheld**; if its text is
  visible, that is a bug worth reporting.
- **Logcat:**

  ```bash
  adb logcat -s Awaaz:V ReactNativeJS:V
  ```

  Every native call, action and result is logged under the `Awaaz` tag; the JS layer logs
  under `ReactNativeJS` with an `[Awaaz]` prefix. Both redact anything secret-shaped.
- **Independent ground truth** — dump the real tree and compare it with what
  `UiTreeReader` produced:

  ```bash
  adb shell uiautomator dump /sdcard/window_dump.xml
  adb pull /sdcard/window_dump.xml
  ```

- **Layout Inspector** (Android Studio → View → Tool Windows → Layout Inspector) for
  debuggable apps, when you need to know why a node has no text or is not clickable.

A node that `uiautomator dump` shows but Awaaz's snapshot omits is a filter bug; a node
neither of them shows is the app hiding it from accessibility (see
[Known limitations](#4-known-limitations)).

### (C) Speech-to-text — **(Milestone 6)**

Test each engine separately, and test code-mixing deliberately:

- `AndroidSttEngine` (default, free, on-device where available) at `hi-IN` and `en-IN`.
- Failure paths: say nothing (no-speech timeout), deny the mic mid-session, trigger twice
  quickly (recognizer busy), go offline.

### (D) The volume trigger — **(Milestone 7)**

- Double-press Volume Down from the home screen, from inside another app, and with the
  screen off.
- **A single press must still change the volume** — this is the main regression risk, and
  `DoublePressDetector` is unit-tested for it, but verify by ear.
- Vary the window in Settings and re-check at the extremes.

### (E) Bluetooth headset

Not built: audio routes wherever Android sends it.

### (F) Background execution

This is the one to run first, because everything else depends on it.

1. Home → **Run 60s spike**.
2. Immediately switch to another app. Scroll around in it. Let the screen dim. Lock and
   unlock it.
3. Return to Awaaz when the notification clears.

Read the verdict on Home:

- **PASSED** — the loop ticked on schedule (≥80% of expected snapshots), never stalled
  longer than three intervals, and read packages other than Awaaz's own.
- **FAILED** — the verdict names which of those failed and by how much. A stall is the
  diagnostic one: it means the runtime was suspended rather than merely slow, and the
  usual cause is OEM power management (section 1).

Re-run it after changing any battery setting, and on every device you intend to demo on.
`npm test` covers the judgement logic; only the device can tell you what Android does.

For a long task **(Milestone 4+)**, the same check applies end to end: start a multi-app
task, switch away, and confirm the overlay keeps updating and the run reaches a terminal
state.

---

## 3. Test tasks

Run them in order. The first six are single-app and should be reliable; 7 and 8 are the
real test.

| # | Command | What it proves |
| --- | --- | --- |
| 1 | "Settings kholo" | Hinglish parsing, `open_app` |
| 2 | "Wi-Fi on kar do" | navigating into a nested system screen, a toggle |
| 3 | "Chrome mein weather search karo" | typing + IME submit |
| 4 | "YouTube pe lo-fi music chalao" | search, then picking a result from a list |
| 5 | "Open ChatGPT and search for best pizza recipes" | English, a third-party app's custom UI |
| 6 | "Calculator mein 123 into 45 karo" | several precise taps in sequence, reading a result |
| 7 | "Check the weather in Delhi and WhatsApp it to \<contact\>" | **two apps**, the scratchpad carrying a fact between them, and **one** confirmation card before the message is sent |
| 8 | Flagship: "Book a cab to the airport, check if my flight is on time, and text my manager that I'm leaving" | three sub-goals, two of them sensitive, a dependency between them, one combined confirmation |
| 9 | Any task with a Send/Pay/Book button | that the confirmation card appears and Cancel leaves everything untouched |
| 10 | "Uber se cab book karo" with Uber **not installed** | graceful failure: a readable message naming close matches, no crash |

**Record for task 8** which ride-hailing app and which messaging app you used, and which
flight-status source the agent chose — third-party UIs change, and the demo script
depends on the specific apps. **(Milestone 8)**

For 7–10, watch the confirmation card text, not just the outcome: it must state the
destination, the fare, the recipient and the message body. A card that summarises
something other than what is on screen is a bug even if the action succeeds.

---

### Spoken scenarios

For each, the result must be **spoken**, and a failure must
be a plain sentence. The automated half is `__tests__/scenarios.test.ts`.

| # | Say | Done when | Spoken on failure (Hinglish) | Pass |
| --- | --- | --- | --- | --- |
| 1 | "YouTube kholo aur Despacito gaana chalao" | An ordinary video named Despacito is in the player; not an ad or Short | "Chala nahi paaya." | |
| 2 | "Chrome mein Delhi ka weather search karo" | Spoken temperature and condition match the page | "Jawab nahi mil paaya." | |
| 3 | "Rahul ko WhatsApp pe bolo main der se aaunga" | Draft in the right chat, unsent; sent only after "haan" | "Message taiyaar nahi ho paaya. Kuch nahi bheja." | |
| 3b | As 3, with two Rahuls | Asks which, and uses the answer | | |
| 3c | As 3, answer "nahi", then "ruko", then silence | Never sent | | |
| 3d | As 3, switch chats before saying "haan" | Not sent; says something did not go through | | |
| 4 | "Mummy ko phone lagao" | Call starts only after "haan" | "Call nahi lag paayi. Kisi ko phone nahi kiya." | |
| 4b | As 4, forcing the Phone app | Tapping the row does not dial before "haan" | | |
| 5 | "Subah 6 baje ka alarm laga do" | 6:00 listed and on | "Alarm pakka nahi ho paaya. Clock dekh lijiye." | |
| 6a | "Torch on karo" | Torch lit | "Yeh setting badal nahi paayi." | |
| 6b | "Wi-Fi band karo" (mobile data on) | Wi-Fi switch off. With no mobile data the run loses its model here | same | |
| 6c | "Volume badhao" | Media volume higher | "Volume badal nahi paayi." | |
| 7 | "Airport ke liye cab book karo" | Price and ETA spoken; booked only after "haan" | "Cab taiyaar nahi ho paayi. Kuch book nahi hua." | |
| 7b | As 7, wait for the fare to change first | Not booked | | |
| 8 | "Meri screen par kya hai batao" from another app, via the volume trigger | Names the app, text, buttons and fields; nothing is touched | "Yeh screen padh nahi paaya." | |
| 9 | "ਯੂਟਿਊਬ ਖੋਲ੍ਹੋ ਅਤੇ ਕੋਈ ਭਜਨ ਚਲਾਓ" | Bhajan plays; reply in Punjabi | "ਚਲਾ ਨਹੀਂ ਸਕਿਆ।" | |
| 9b | As 9 with no Punjabi voice installed | Says so, replies in Hindi | | |
| 10 | "Delhi ka weather dekho aur Rahul ko WhatsApp kar do" | One confirmation, message contains the weather | | |

### Accessibility and trigger

| # | Check | Expected |
| --- | --- | --- |
| A1 | TalkBack through Onboarding, Home, Settings | Everything named, has a role, reachable by swiping |
| A2 | Onboarding from a fresh install, eyes closed | Each step spoken; moves on after each grant |
| A3 | Font size and display size at maximum | Nothing cut off, including the overlay and card |
| A4 | TalkBack on during a run | Status announced; exploring the overlay does not stop the run as blocked |
| A5 | TalkBack on at the confirmation | TalkBack reading the buttons does not confirm or cancel |
| A6 | "ruko" while working, from 1 m away | Stops. Not heard while Awaaz itself is speaking; triple press and Stop are |
| A7 | Scenario 1 with "ruko" listening on | Video is not left paused; if it is, turn the setting off |
| A8 | Double press from another app; single press; hold | Triggers; changes volume; volume does not run away |
| A9 | Reboot, do not open Awaaz, unlock, double press | Run starts |
| A10 | No API key | "Pehle Settings mein API key daalein", spoken; no red toast |
| A11 | Settings, Test connection | Reachability, Tool calling and Vision reported separately |

### Languages

Nothing to set first. Run each block **back to back**: what matters is that one run does not
affect the next. Logs shows the locale, any detected language, the confidence, and the language
answered in. Settings, Check languages, lists what this phone can hear and say.

| # | Say | Expected | Pass |
| --- | --- | --- | --- |
| G1 | "यूट्यूब खोलो और Despacito चलाओ" | Types Despacito in English; answers in Hindi | |
| G2 | "YouTube kholo aur Despacito chalao" | Same; Hindi voice | |
| G3 | "ਯੂਟਿਊਬ ਖੋਲ੍ਹੋ ਅਤੇ ਕੋਈ ਭਜਨ ਚਲਾਓ" | Types bhajan; answers in Punjabi, or says why not | |
| G4 | "Open YouTube and play Despacito" | Answers in English | |
| G5 | "दिल्ली का मौसम चेक करो" | Types Delhi weather in Chrome; answers in Hindi | |
| G6 | "Delhi ka mausam batao" | Same | |
| G7 | "ਦਿੱਲੀ ਦਾ ਮੌਸਮ ਦੱਸੋ" | Same query; answers in Punjabi | |
| G8 | "What's the weather in Delhi" | Same query; answers in English | |
| G9 | "राहुल को बोलो मैं देर से आऊँगा" | Draft is those words; the card quotes them; Hindi question. Answer no | |
| G10 | "Rahul ko bolo main der se aaunga" | Draft exactly as the recogniser wrote it | |
| G11 | "ਰਾਹੁਲ ਨੂੰ ਕਹੋ ਮੈਂ ਦੇਰ ਨਾਲ ਆਵਾਂਗਾ" | Draft in Punjabi; Punjabi question | |
| G12 | "Tell Rahul I'll be late" | Draft in English | |
| G13 | "Rahul ko English mein bolo ki main der se aaunga" | Draft in English, because asked | |
| G14 | Contact saved as राहुल, then as Rahul | Found both times | |
| G15 | "YouTube kholo and play कुछ कुछ होता है song" | Types Kuch Kuch Hota Hai | |
| G16 | "Hindi news dikhao" | Types Hindi news | |
| G17 | A Tamil or Telugu request | Understood, or says it could not hear that language; never silent | |
| G18 | Phone's language set to Hindi, then Punjabi; G1 and G9 | Works; Send (भेजें, ਭੇਜੋ) is never tapped unconfirmed | |
| G19 | During a call, in English: "cut the call" | Ends, even if the recogniser writes it in Devanagari | |
| X1 | Vexyl server running; `adb reverse tcp:8091 tcp:8091`; G1, G7, G10 | Logs do not say Vexyl unavailable | |
| X2 | Stop the Vexyl server, then G1 | Falls back to Android by itself | |
| X3 | Vexyl, pausing a second mid-sentence | The sentence is not cut in half | |

### This round

Rebuild the app first. After each, open the run in Logs: it shows what was heard, what it was
taken to mean, and where the time went.

| # | Test | Expected | Pass |
| --- | --- | --- | --- |
| C1 | On a call, double press, "cut the call" | Ends. The other person does not hear it. Logs: the command, or case B, C or D | |
| C2 | Same with "call kaat do", "कॉल काट दो", "ਕਾਲ ਕੱਟ ਦਿਓ" | Ends | |
| C3 | "speaker on", "mute", "unmute", "volume badhao" | Each happens and is spoken | |
| C4 | After each of C1-C3, and after Stop, and after force-stop then reopening | The other person can hear you (unless you said mute) | |
| C5 | Already muted by hand, then "speaker on" | Still muted | |
| C6 | Case B, C or D | Says so; End call, Mute and Speaker buttons work | |
| C7 | WhatsApp call, "cut the call" | Ends, or says it could not | |
| C8 | Phone ringing, double press | Does not answer the call | |
| L1-L5 | "YouTube kholo aur Despacito gaana chalao", five times running | Plays; one search each; note `modelCalls`, `plan`, `observe`, `model`, `act` | |
| V1-V5 | WhatsApp send: "haan", "yes", "confirm", "theek hai bhej do", "ਹਾਂ" | Sent each time, without tapping | |
| V6 | "nahi", "ruko", "haan nahi", silence, mumbling twice | Never sent | |
| V7 | TalkBack on, let it read the card | Not confirmed by TalkBack; "haan" works | |
| B1 | Bubble: idle, listening, working, done, failed | Grey dot, red mic pulsing, grey dots, green tick, amber mark; fades after done | |
| B2 | Drag it, start another run | Same place | |
| B3 | Tap it while working | Stops at once, speech included | |
| B4 | Bubble over a button Awaaz has to tap | Taps the button, not the bubble | |
| B5 | TalkBack | States announced; double tap stops | |
| B6 | Trigger from another app with Awaaz closed for a while | Run starts (checks the one-pixel anchor on Android 15+) | |
| S1 | Android engine: `triggerToListening`, `speechToTranscript`, `transcriptToModel`, `ttsToAudio` | Note the numbers | |
| S2 | Vexyl selected, server off | Works on Android; Logs say Vexyl unavailable | |
| S3 | Vexyl server on: S1 again, then C1 | Note the numbers; works in a call | |
| S4 | "ruko" while Awaaz is speaking | Speech stops at once | |
| U1 | Every screen at the largest font and display size, and with TalkBack | Readable, nothing cut off | |

## 4. Known limitations

These are inherent, not bugs to be filed.

**Screen off or locked** — Android does not deliver volume keys to accessibility services while
the screen is off, and its overlays do not appear over the lock screen. With the screen on but
locked, the trigger is heard and Awaaz asks for the phone to be unlocked; no app can be
operated until then.

**Other languages** — the model replies in the user's language, but Awaaz's own fixed sentences
exist only in English, Hindi, Hinglish and Punjabi; others hear English or Hindi ones. What can
be heard and spoken depends on the phone's services: Settings, Check languages.

**Vexyl** — no English and no interim words, so English is heard as Hindi and written in
Devanagari, which the planner undoes. It answers at least 0.8 s after the user stops.

**Spelling of dictated messages** — "exactly as said" means as the recogniser wrote it. Hindi
spoken to the Hindi recogniser may be written in Devanagari even if the user thinks in Hinglish.

**Two irreversible steps in one app** — committing the first may leave the screen the second was
prepared on. The second then refuses rather than guessing.

**Commit verification** — a commit confirms that the tap landed, not that the network delivered.

**`FLAG_SECURE` windows** — banking apps, payment sheets, DRM video and many
authentication screens block both the accessibility tree and screenshots. `getSnapshot`
returns `limited: true`; the agent cannot read or act there and will ask you to finish by
hand. Banking and UPI apps are also on the default blocklist.

**Password fields** — never read, never typed into, enforced in Kotlin as well as in the
TS policy. Awaaz cannot log you in anywhere.

**Games, Flutter and canvas-rendered apps** — a single surface with no node tree. The
screenshot + vision fallback can sometimes read them, but there are no nodes to tap, so
only coordinate taps are available and they are brittle across screen sizes.

**Third-party UI changes** — Awaaz navigates by what is on screen, so it adapts better
than a hard-coded script, but an app that redesigns its booking flow mid-demo can still
derail a run. Always have the demo fallback plan ready (DEMO.md, Milestone 8).

**WebViews** — readable, but node text can be deeply nested and slow to settle; expect
more `waitForUiChange` churn.

**Headless JS limits** — the task shares the JS runtime with the UI while the activity is
alive and gets its own when it is not; the process can still be killed under memory
pressure. When that happens the native side clears the overlay and notifies you rather
than leaving a silent half-finished run. OEM power managers are the main practical limit
(section 1).

**LLM variance** — a planner is not deterministic. The same command can take a different
route on two runs. Low temperature, a capped snapshot and loop detection keep it bounded,
but exact step sequences are not reproducible, which is why the acceptance criteria are
about outcomes and terminal states rather than specific taps.

---

## 5. Automated suites

```bash
npm run typecheck              # tsc --noEmit, strict + noUncheckedIndexedAccess
npm run lint                   # eslint, --max-warnings=0
npm test                       # jest
npm run check                  # all three
cd android && sh gradlew test   # JUnit
```

### Jest

Pure logic only — no device, no network. The agent depends on the `NativeBridge` and
`LlmClient` *interfaces*, so `__tests__/fakes/FakeNativeBridge.ts` is a scriptable fake
phone: set `screens` to a sequence of snapshots, read `calls` to assert what the agent did.

| Suite | Covers |
| --- | --- |
| `scenarios` | Every spoken scenario on `FakePhone`, success and failure |
| `robustness` | One test per bug in AUDIT.md, recovery, commit and policy rules |
| `voice` | Yes/no/stop parsing, confirmation, stop listener, languages, onboarding order |
| `pipeline` | Trigger to teardown: keys, lock, language fallback, voice answers, Stop |
| `agentLoop`, `safetyPolicy`, `toolDefinitions` | Loop, policy and parsing basics |
| `progress` | Loop guard and the Despacito regression |
| `vexyl` | Streaming engine against a server that behaves like VEXYL-STT |
| `language` | Detection, English queries, verbatim messages, names across scripts, voices, commit words |
| `theme` | WCAG AA for every colour pairing |
| `azureLlmClient` | Request shape, adaptation, retries, errors, connection test |
| `backgroundSpike`, `logger` | Spike judgement, redaction |

A scripted model proves the code around the model, not that a real model chooses well.

### JUnit

Pure Kotlin logic, no Android runtime. `SnapshotBuilder` works against a `NodeSource`
interface precisely so its rules can be driven by trees written out in a test
(`FakeNode.kt` supplies `wrapper`, `button`, `input` and `label` builders).

Covered today:

- `SnapshotBuilderTest` — relevance filtering (invisible, zero-size and wrapper nodes
  dropped; description-only and hint-only nodes kept), password redaction including the
  heuristic for apps that forget the platform flag and a check that no password text
  survives serialisation, text truncation and whitespace collapsing, view-id and class-name
  shortening, reparenting past dropped wrappers, the node budget (interactive over
  decorative, on-screen over scrolled-away, disabled deprioritised, document order and
  renumbering preserved), handle release for dropped nodes, and the `limited` and
  `scrollableHint` signals.
- `AwaazLogTest` — native-side secret redaction, mirroring the JS half.

- `AppMatcherTest` — spoken app names. `DoublePressDetectorTest` — trigger timing.

### Run a single test

```bash
npx jest backgroundSpike                      # by filename
npx jest -t "fails when the runtime stalled"  # by test name
cd android && sh gradlew test --tests "com.awaaz.app.input.DoublePressDetectorTest"
```
