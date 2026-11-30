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
cd android && ./gradlew assembleDebug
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
- `CloudSttEngine` (Azure transcription deployment) — better on Hinglish and regional
  accents, costs a request per utterance.
- Failure paths: say nothing (no-speech timeout), deny the mic mid-session, trigger twice
  quickly (recognizer busy), go offline.

### (D) The volume trigger — **(Milestone 7)**

- Double-press Volume Down from the home screen, from inside another app, and with the
  screen off.
- **A single press must still change the volume** — this is the main regression risk, and
  `DoublePressDetector` is unit-tested for it, but verify by ear.
- Vary the window in Settings and re-check at the extremes.

### (E) Bluetooth headset — **(Milestone 7)**

- Pair a headset, enable "Prefer Bluetooth mic", trigger a run and confirm audio routes
  through the headset (API 31+ communication device, SCO below).
- Disconnect the headset mid-listen: it must fall back to the phone mic, not die.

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

## 4. Known limitations

These are inherent, not bugs to be filed.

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
cd android && ./gradlew test   # JUnit
```

### Jest

Pure logic only — no device, no network. The agent depends on the `NativeBridge` and
`LlmClient` *interfaces*, so `__tests__/fakes/FakeNativeBridge.ts` is a scriptable fake
phone: set `screens` to a sequence of snapshots, read `calls` to assert what the agent did.

Covered today:

- `backgroundSpike.test.ts` — the spike's pass/fail judgement (tick ratio, stall
  detection, interval-scaled gap limit, reach) tested separately from its timing, plus
  integration runs against the fake bridge including abort.
- `logger.test.ts` — secret redaction, including that ordinary agent logs stay readable.

Arriving with their milestones: SafetyPolicy keyword/package/staging rules, tool-call and
plan parsing from malformed LLM JSON, `AzureLlmClient` request building and
retry/backoff/error mapping against a mocked `fetch`, and `AgentLoop` end to end — success,
replan after a failed sub-goal, loop detection, max steps, `ask_user`, user cancel, and
stage → confirm → commit.

### JUnit

Pure Kotlin logic, no Android runtime. `SnapshotBuilder` works against a `NodeSource`
interface precisely so its rules can be driven by trees written out in a test
(`FakeNode.kt` supplies `wrapper`, `button`, `input` and `label` builders).

Covered today (24 tests):

- `SnapshotBuilderTest` — relevance filtering (invisible, zero-size and wrapper nodes
  dropped; description-only and hint-only nodes kept), password redaction including the
  heuristic for apps that forget the platform flag and a check that no password text
  survives serialisation, text truncation and whitespace collapsing, view-id and class-name
  shortening, reparenting past dropped wrappers, the node budget (interactive over
  decorative, on-screen over scrolled-away, disabled deprioritised, document order and
  renumbering preserved), handle release for dropped nodes, and the `limited` and
  `scrollableHint` signals.
- `AwaazLogTest` — native-side secret redaction, mirroring the JS half.

`DoublePressDetector` timing arrives with Milestone 7.

### Run a single test

```bash
npx jest backgroundSpike                      # by filename
npx jest -t "fails when the runtime stalled"  # by test name
cd android && ./gradlew test --tests "com.awaaz.app.input.DoublePressDetectorTest"
```
