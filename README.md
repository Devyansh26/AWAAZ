# Awaaz

**An advanced, voice-first AI companion that operates your smartphone apps and executes
complex multi-step workflows through natural, hands-free conversation.**

Despite owning powerful smartphones, users waste countless hours navigating fragmented,
multi-step app interfaces just to perform everyday tasks. Booking a cab, checking a
flight and messaging a colleague is one intention and three apps — a dozen taps, two
keyboards and a lot of context-switching.

Awaaz collapses that into a sentence. You double-press Volume Down from any screen and
speak — in Hindi, Hinglish, English or another Indian language. Awaaz turns what you said
into a plan, then carries the plan out across your apps by reading the screen, choosing an
action, performing it and verifying the result. Irreversible steps (sending, booking,
paying) are prepared but held: they all commit together behind a single confirmation tap.

> **Status.** The full path is built: trigger, speech, planning, acting, one confirmation by
> voice or tap, spoken result. It is covered by Jest and JUnit against a fake phone; the
> scenarios still need checking on a physical device. See [Milestones](#milestones).

---

## Architecture

Awaaz is a hybrid app, split along one rule: **Kotlin owns anything that needs an Android
system API; TypeScript owns the brain and the screens.** They meet at a single typed
bridge.

```
┌──────────────────────────── JavaScript (Hermes) ─────────────────────────────┐
│                                                                              │
│  src/ui/            Onboarding · Home · Settings · Logs · Debug  (React)     │
│  src/agent/         AgentLoop · Planner · PromptBuilder · Scratchpad         │
│                     SafetyPolicy · ToolDefinitions · LlmClient               │
│  src/stt/           SttEngine (Android) · StopListener                       │
│  src/data/          settings · run history (MMKV)                            │
│                                                                              │
│                 ┌──────────────────────────────────────────┐                 │
│                 │  NativeBridge  (src/native/types.ts)     │  ← the agent    │
│                 │  interface — fakeable in tests           │    depends on   │
│                 └──────────────────────────────────────────┘    this, not    │
│                                    │                             on Android  │
└────────────────────────────────────┼─────────────────────────────────────────┘
                                     │
          AwaazNative TurboModule ────┼──── DeviceEventEmitter (native → JS)
          (promises, JSON payloads)   │     trigger · stop · stt · confirmation
                                     │
┌────────────────────────────────── Kotlin ───────────────────────────────────┐
│                                                                             │
│  bridge/     AwaazNativeModule · AwaazPackage · AwaazEventBus                │
│  service/    AwaazAccessibilityService   ← reads the screen, performs taps    │
│              AwaazForegroundService      ← keeps the run alive + Stop action  │
│              AwaazAgentHeadlessService   ← hosts the JS loop (Headless JS)    │
│              AwaazTileService            ← Quick Settings trigger             │
│  screen/     UiTreeReader → ScreenSnapshot (compact, capped, id-mapped)      │
│  actions/    ActionExecutor (click · typeText · scroll · swipe · global)     │
│  overlay/    OverlayController — WindowManager Views, not React              │
│  input/      DoublePressDetector (Volume-Down trigger)                      │
│  voice/      AndroidSttController · AudioRecorder · TtsController · BT mic   │
│  security/   SecureStore (Keystore AES-GCM)                                  │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

Three things follow from this split and are worth knowing up front:

**Node handles never leave Kotlin.** `UiTreeReader` keeps the private
`id -> AccessibilityNodeInfo` map; JS only ever sees small integers scoped to a
`snapshotId`. An action aimed at a screen that has already changed is rejected with
`STALE_SNAPSHOT` rather than tapping something else.

**The overlay is native.** It has to stay on screen while the RN activity is in the
background, so it is built from classic Android Views driven by state pushed from JS — not
React. It also earns Awaaz its Android 12+ foreground-service exemption: the overlay
window is shown *first*, then the microphone service starts.

**The agent loop runs in a Headless JS task.** A run happens while *other* apps own the
screen, so the loop cannot live in a React component. `AwaazAgentHeadlessService` hosts
`AwaazAgentTask` (registered in `index.js`) with no timeout. Whether Android actually lets
a JS loop run that way is not an assumption — Milestone 1 measures it, see
[The background-execution spike](#the-background-execution-spike).

---

## Build and run

### Prerequisites

| Tool | Version used here |
| --- | --- |
| Node | 22.14 (`>= 22.11` required) |
| JDK | 21 (Corretto 21.0.9) |
| Android SDK | platform 37, build-tools 37.0.0, platform-tools |
| NDK | 27.1.12297006 |
| CMake | 3.31.6 |

The New Architecture compiles C++, so the NDK and CMake are not optional. Point the build
at your SDK in `android/local.properties`:

```properties
sdk.dir=D:/Android/Sdk
```

Install the SDK pieces without Android Studio if you prefer:

```bash
sdkmanager "platform-tools" "platforms;android-37.0" "build-tools;37.0.0" \
           "ndk;27.1.12297006" "cmake;3.31.6"
```

### If your system drive is short on space

A clean New Architecture build needs roughly **8–10 GB** free: the Gradle cache
(`~/.gradle`, 3 GB+), the AGP/NDK intermediates, and a large temp directory. Gradle's
failure mode here is a confusing one — dependency *resolution* errors that say
`There is not enough space on the disk` rather than anything about disk space being the
real problem.

Move both off the system drive if it is tight:

```bash
# bash / git-bash
export GRADLE_USER_HOME=/d/Android/gradle-home
export TMP=/d/tmp/build TEMP=/d/tmp/build
```

```powershell
# PowerShell
$env:GRADLE_USER_HOME = 'D:\Android\gradle-home'
$env:TMP = 'D:\tmp\build'; $env:TEMP = 'D:\tmp\build'
```

Copy an existing `~/.gradle/wrapper` into the new location first, or the wrapper will
re-download the Gradle distribution.

### Run it

```bash
npm install
npm start                      # Metro, in its own terminal
npm run android                # build, install, launch on the connected device
```

Or build the APK directly:

```bash
cd android && sh gradlew assembleDebug
# → android/app/build/outputs/apk/debug/app-debug.apk
```

A clean build compiles native code for all four ABIs and takes a while. While developing,
build only the one your device uses:

```bash
./gradlew assembleDebug -PreactNativeArchitectures=arm64-v8a
```

(`adb shell getprop ro.product.cpu.abi` tells you which.) Keep the full set for anything
you hand to someone else.

Awaaz needs a **real device**. An emulator can run the UI, but the whole point is
operating other apps, and the apps worth driving (ride-hailing, messaging) are not on an
emulator.

### Checks

```bash
npm run typecheck     # tsc --noEmit, strict
npm run lint          # eslint, --max-warnings=0
npm test              # jest
npm run check         # all three
cd android && sh gradlew test  # JUnit, pure Kotlin logic
```

## Run with Docker

A phone app cannot run inside Docker. These containers check the project and build the APK;
trying it needs an Android phone. **No secret is needed**: keys are entered in the app's Settings
and kept in the phone's Keystore. `.env` and the rest of the repository outside a fixed list are
not mounted into any container, and no source enters an image.

```bash
docker compose run --rm check             # typecheck, lint, all tests
docker compose run --rm android-build     # builds dist/awaaz-debug.apk (arm64-v8a)
adb install -r dist/awaaz-debug.apk

AWAAZ_ABIS=all docker compose run --rm android-build      # every ABI; much slower

docker compose --profile metro up metro   # optional: serves live JavaScript
adb reverse tcp:8081 tcp:8081             # on the computer the phone is plugged into
```

The APK contains its JavaScript, so `metro` is not needed to run it. `METRO_PORT` changes the
port if 8081 is taken.

| | Measured (arm64-v8a, x86-64 laptop) |
| --- | --- |
| `check` | 1 min 20 s |
| Android image, first time | 7 min 30 s, 4.7 GB |
| First APK | 11 min 30 s |
| Disk in total | allow 8-10 GB |

Later runs reuse the `npm-cache` and `gradle-cache` volumes. `docker compose down -v` removes
them. `dist/` is created by Docker, so it may belong to root; set `HOST_UID` and `HOST_GID` if
yours are not 1000.

| Without a phone you can verify | Only with a phone |
| --- | --- |
| It builds from a clean checkout | Anything seen, heard or tapped |
| Planning, acting, staging and confirmation logic, against a fake phone | Real apps, real models |
| Voice answers and loop guards, from scripted transcripts | Microphone, speech, calls |
| The streaming engine, against a mock server | The trigger, bubble and TalkBack |
| Colour contrast | How it looks |

### First launch

The app opens on a setup checklist with live state and a deep link per row:
accessibility service, microphone, display-over-other-apps, notifications, and
(recommended) battery-optimisation exemption. [TESTING.md](TESTING.md) covers the
Android 13+ "Allow restricted settings" step that side-loaded builds hit, and the OEM
autostart settings that Xiaomi/Oppo/Vivo devices need.

---

## The background-execution spike

Section 0 of Awaaz's design has one load-bearing assumption: that a JavaScript loop can
keep reading the screen while the user is in another app. If that is false, the agent loop
belongs in Kotlin, and finding out after building it in TypeScript would be expensive.

So Home carries a **Run 60s spike** control. It starts the foreground service, starts the
headless task, and polls `getSnapshot()` once a second for a minute while you switch to
another app. It then judges three things:

- **liveness** — did roughly the expected number of ticks land (≥80%)?
- **smoothness** — was any single gap between ticks far longer than the interval? A
  frozen-then-resumed runtime shows up here even when the totals look fine.
- **reach** — were packages other than Awaaz's own actually read?

The verdict, the counters and the apps seen are shown on Home and persisted, so the result
survives the task dying. `src/agent/backgroundSpike.ts` holds the logic and
`__tests__/backgroundSpike.test.ts` tests the judgement separately from the timing.

---

## LLM

Awaaz calls **Azure OpenAI** (Azure AI Foundry) through its OpenAI-compatible `v1` API:

```
POST {AZURE_BASE_URL}/chat/completions
```

### Through your own server (the normal way)

A key on a phone is a key you cannot hand to a tester. So the app's usual path is not
Azure directly but [`awaaz_server/`](awaaz_server/README.md) — a dependency-free Node
proxy that holds the key in its own `.env` and adds it to each request:

```
Awaaz on a phone  ──POST /v1/chat/completions──▶  awaaz_server  ──+ api-key──▶  Azure
```

```bash
cd awaaz_server
cp .env.example .env     # fill in AZURE_BASE_URL and AZURE_API_KEY
npm start                # then expose it: cloudflared tunnel --url http://localhost:8787
```

That public URL is compiled into the app as `AWAAZ_SERVER_URL` in
`src/data/AgentConfig.ts` — one line, then rebuild. A tester installs the APK and it
works: there is no endpoint to paste, no key on the phone, and no model settings in the
UI at all (Settings shows the server read-only). If the server sets `AWAAZ_PROXY_TOKEN`,
that one value is typed in per phone under **Settings → Awaaz server → Server token**,
so only the phones you give it to can spend your quota.

### Or straight from the phone

Leaving `AWAAZ_SERVER_URL` empty falls back to calling Azure from the device. There is no
UI for it — the key has to be placed in the Keystore by other means — so this is a
development path only. Defaults live in `src/data/AgentConfig.ts`:

| Setting | Default |
| --- | --- |
| `AZURE_BASE_URL` | `https://devyans-resource.services.ai.azure.com/openai/v1` |
| `DEPLOYMENT_NAME` | `gpt-6-luna` (sent as the `model` field) |

**Getting your own:** in the [Azure AI Foundry portal](https://ai.azure.com) create (or
open) a project, deploy a chat model that supports tool calling, then take

- **endpoint** — the project's Azure OpenAI endpoint, with `/openai/v1` appended;
- **deployment name** — whatever you named the deployment, *not* the base model name;
- **API key** — Keys and Endpoint on the resource.

Paste all three into Awaaz's Settings and use **Test connection**, which checks
reachability, a trivial tool call, and (if vision is enabled) an image input, reporting
clearly if the deployment supports neither.

The key is stored through `AwaazNative.setSecret` in the Android Keystore and is never
written to logs — both loggers redact anything secret-shaped. A key on a device can still
be extracted from a rooted phone, which is the reason the server above exists;
[SECURITY.md](SECURITY.md) covers the threat model.

---

## Languages

There is no language to choose. Speak Hindi, Hinglish, English, Punjabi or another Indian
language; Awaaz works out which on every run, searches and operates apps in English, and answers
in the language you used. Messages you dictate keep your words.

Speech is recognised by Android, or by a self-hosted
[VEXYL-STT](https://github.com/vexyl-ai/vexyl-stt) server chosen in Settings:

```bash
adb reverse tcp:8091 tcp:8091     # server on the computer the phone is plugged into
```

Then set the server to `ws://127.0.0.1:8091`, or your computer's address on the same Wi-Fi. If it
cannot be reached Android is used.

---

## Package visibility

Awaaz has to turn "WhatsApp" or "Uber" into a launchable package, which on Android 11+
needs declared visibility. The manifest uses a targeted `<queries>` block (launcher
intent, https VIEW, speech and TTS services) rather than `QUERY_ALL_PACKAGES`: it is
enough for `open_app`'s fuzzy label matching, and `QUERY_ALL_PACKAGES` is a
Play-restricted permission that would be rejected as over-broad.

---

## Milestones

| # | Scope | State |
| --- | --- | --- |
| 1 | Scaffold, permissions, bridge, accessibility service, background spike | done |
| 2 | `UiTreeReader`, `ScreenSnapshot`, Debug screen | done |
| 3 | `ActionExecutor`, system controls | done |
| 4 | Azure client, Planner, AgentLoop, SafetyPolicy, staged confirmation, done-criteria | done |
| 5 | Overlay, foreground service, headless task, Quick Settings tile | done |
| 6 | Android STT, TTS, voice confirmation, spoken stop | done; VEXYL-STT streaming engine, untested against a live server |
| 7 | Double Volume-Down trigger | done; Bluetooth mic not built |
| 8 | Settings, history, vision fallback, scenarios | done in code; device hardening outstanding |

---

## Documentation

- [TESTING.md](TESTING.md) — device setup, the layered test plan, test tasks, known limits
- [SECURITY.md](SECURITY.md) — accessibility-service risk, key storage, the safeguards
- `DEMO.md` — the two-minute flagship demo script (written in Milestone 8, when there is a demo to script)
- [PITCH.md](PITCH.md) — the submission text, how it works, honest limitations
- [AUDIT.md](AUDIT.md) — the findings the reliability work started from
- [DECISIONS.md](DECISIONS.md) — every ambiguous call and why it went that way

## Privacy

No analytics, no telemetry, no account. Everything stays on the device except the Azure
OpenAI calls (the LLM, and optional cloud transcription), which carry only what the agent
needs: your command, a compacted description of the current screen, and the facts it has
gathered during the run.
