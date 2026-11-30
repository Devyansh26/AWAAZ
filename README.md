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

> **Status: Milestone 2 of 8.** Awaaz can see: the accessibility service is wired up, the
> UI tree reader turns any app's screen into a compact snapshot, and the Debug screen shows
> exactly what the agent would see. Acting on it is Milestone 3; the planner and LLM client
> Milestone 4; voice Milestone 6. See [Milestones](#milestones) for what works today.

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
│  src/stt/           SttEngine (Android | Cloud)                              │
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
cd android && ./gradlew assembleDebug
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
cd android && ./gradlew test   # JUnit, pure Kotlin logic
```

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

Defaults live in `src/data/AgentConfig.ts` and every one is editable in Settings:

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
be extracted from a rooted phone; [SECURITY.md](SECURITY.md) explains the `proxyBaseUrl`
setting that moves it off the device entirely.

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
| 1 | RN scaffold, manifest, permissions onboarding, `AwaazNative` skeleton, accessibility service, **background-loop spike** | **done** |
| 2 | `UiTreeReader` / `ScreenSnapshot`, Debug screen JSON dump | **done** |
| 3 | `ActionExecutor` (all actions) + manual action runner | next |
| 4 | `AzureLlmClient`, Planner, Scratchpad, PromptBuilder, AgentLoop, SafetyPolicy, staged confirmation | |
| 5 | Native overlay, foreground service, headless agent service, Quick Settings tile | |
| 6 | STT engines, TTS, full voice pipeline (Hindi / Hinglish / English) | |
| 7 | Double Volume-Down trigger, Bluetooth mic routing | |
| 8 | Settings, run history, vision fallback, flagship scenario hardening, docs | |

---

## Documentation

- [TESTING.md](TESTING.md) — device setup, the layered test plan, test tasks, known limits
- [SECURITY.md](SECURITY.md) — accessibility-service risk, key storage, the safeguards
- `DEMO.md` — the two-minute flagship demo script (written in Milestone 8, when there is a demo to script)
- [PITCH.md](PITCH.md) — the submission text, how it works, honest limitations
- [DECISIONS.md](DECISIONS.md) — every ambiguous call and why it went that way

## Privacy

No analytics, no telemetry, no account. Everything stays on the device except the Azure
OpenAI calls (the LLM, and optional cloud transcription), which carry only what the agent
needs: your command, a compacted description of the current screen, and the facts it has
gathered during the run.
