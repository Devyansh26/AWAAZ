# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Awaaz is an Android-only, voice-first agent that operates other apps through an accessibility service. Bare React Native 0.88 (New Architecture, Hermes, no Expo): TypeScript holds the agent and UI, Kotlin holds everything that needs an Android system API.

## Commands

```bash
npm install
npm start                    # Metro
npm run android              # build, install, launch on a connected device
npm run check                # typecheck + lint (--max-warnings=0) + jest

npx jest __tests__/safetyPolicy.test.ts      # one file
npx jest -t "part of a test name"            # one test

cd android
./gradlew assembleDebug -PreactNativeArchitectures=arm64-v8a   # one ABI; much faster than all four
./gradlew test                                                 # Kotlin JUnit
./gradlew test --tests "com.awaaz.app.input.DoublePressDetectorTest"

adb install -r android/app/build/outputs/apk/debug/app-debug.apk
adb logcat -s Awaaz:V ReactNativeJS:V
adb reverse tcp:8081 tcp:8081                # if the device cannot reach Metro
adb shell uiautomator dump /sdcard/window_dump.xml   # what the tree really looks like

cd awaaz_server && npm start                 # the model proxy; npm test for its 39 tests

docker compose run --rm check                # checks in a clean container
AWAAZ_ABIS=all docker compose run --rm android-build # dist/awaaz-debug.apk
docker compose --profile metro up metro      # Metro only when asked for; it takes 8081
```

- `npm run build:debug` calls `gradlew.bat`, so it only works on Windows. `android/gradlew` is committed without the executable bit; use `sh gradlew` if it won't run.
- Gradle needs JDK 21, NDK 27.1.12297006, CMake 3.31.6, and the SDK path in `android/local.properties` (not committed). Node >= 22.11.
- Real behaviour needs a physical device; the manual plan is in `TESTING.md`.
- minSdk 26, compileSdk 37, targetSdk 36, Kotlin 2.2.0 (`android/build.gradle`).
- Do not run the Docker commands yourself; they are here for humans. Verify with the local checks.
- `README.md` has the full architecture tour and device setup, `TESTING.md` the manual scenarios, `DECISIONS.md` the design calls, `SECURITY.md` the threat model, `PITCH.md` the product framing. `AUDIT.md` is stale, and README's Kotlin tree still lists a Bluetooth mic that does not exist.

## Architecture

### The run path

A trigger (volume double-press, Quick Settings tile, overlay, Home text box) leads to `startRun` in `src/agent/triggerListener.ts`, which starts the Headless JS task registered in `index.js`. With no JS runtime alive (reboot, process kill), `RunLauncher.kt` starts the services natively instead. That goes `agentTask.ts` -> `runPipeline.ts` (listen, plan, act, confirm, speak, record) -> `AgentLoop.ts`.

- **The run lives in the headless task, not React**, because other apps own the screen during it. Report progress through MMKV (`src/data/`) and the overlay, never React state. Awaaz's overlay is native Views for the same reason.
- **Overlay before foreground service, always.** A visible overlay is what permits a background service start on Android 12+. `AwaazForegroundService` (notification, wake lock, mic) then precedes `AwaazAgentHeadlessService`.
- The headless task name must match in `src/agent/taskName.ts` and `AwaazAgentHeadlessService.TASK_NAME`.
- The pipeline must always stop the foreground service; a throw out of the task would be swallowed by RN and leave it running.

### The agent

`Planner` turns the sentence into sub-goals once; `AgentLoop` then runs observe -> one tool call -> safety check -> act per sub-goal. It depends only on the `NativeBridge` and `LlmClient` interfaces and reports through `AgentCallbacks`, so it runs under Jest with `__tests__/fakes/`.

Success is checked in code: `doneCriteria.ts` tests each `goal_done` against the screen by the sub-goal's `kind`, so adding a scenario means a `SCENARIO_KINDS` entry, a criterion, a failure sentence in every `messages.ts` table, prompt guidance, and a test in `__tests__/scenarios.test.ts` (which uses `FakePhone`, a fake with screen transitions).

Everything Awaaz itself says comes from `messages.ts`. Never show or speak an error's own message; map it.

`Scratchpad` is the only thing that crosses a sub-goal boundary: read a flight status in a browser, write it into WhatsApp. It is a capped flat string map, goes into every prompt, and the `remember` tool is the only way in.

`screen.ts` holds the pure questions about a snapshot, shared by the loop, `SafetyPolicy` and `doneCriteria`. `identityOf`/`NodeIdentity` is what "the same control" means at commit time, so change it with the commit rules in mind.

There is one microphone. In `runPipeline.ts`, anything that listens mid-run goes through `exclusively`, which pauses the stop listener. `speak` queues and resolves when speech ends; `stopSpeaking` drops the queue. Every listening session has an id and events from other sessions are ignored.

During a call the system recogniser's process is silenced, so `AudioCapture.kt` records in ours (allowed for an accessibility service) and feeds it through a pipe or a WebSocket. `listenOnce` mutes the call first and restores it in `finally`; `CallController` also restores on service start, process start and a 30 s watchdog. Never open a microphone in a call without that mute.

`ProgressGuard` refuses repeated actions and resubmitted queries. `play_media` picks its result and recognises playback in code, without the model. Waits use `awaitSettled(lastActAt, ...)`; do not add fixed sleeps.

Speech engines implement `SttEngine`. Everything VEXYL-STT-specific is in `src/stt/vexyl/protocol.ts`, taken from the owner's plugin and the server's source. It has no language detection and no English, and `lang` in its `final` is an echo.

**There is no language setting.** Each run starts at `FIRST_LOCALE` and works out `runLanguage` (in `runPipeline.ts`, discarded afterwards): `deviceLanguage()` until the user speaks, then `detectLanguage(transcript)`, then the plan's `replyLanguage`. Never persist it.

Understand in any language, act in English, reply in the user's. Goals, facts and searches are English; `summary`, `question`, `reason` and `description` arguments are spoken, so they are in the reply language. The planner is checked (`languageProblems`), re-asked once, then repaired by transliteration. `typing.ts` decides what is really typed: English in searches, dictated messages verbatim, contact names in either script. `voiceFor` picks the voice per sentence from its script.

Colours live only in `src/ui/theme.ts` (contrast enforced by `theme.test.ts`). The overlay is native and repeats its few.

A tool spans `types.ts` (zod args and `AgentAction`), `ToolDefinitions.ts` (schema and `parseToolCall`), `AgentLoop.perform` or `handleTerminalAction`, and, if it touches the device, the bridge files below. The fixed tool vocabulary is part of the prompt-injection defence.

Failure convention: device actions **resolve** with `success: false` so the model can react; model failures **throw** `LlmError`. `AgentLoop.run` and `runPipeline` never throw.

### The model

`AgentLoop` sees only the `LlmClient` interface; `AzureLlmClient` is the one implementation, speaking Azure AI Foundry's OpenAI-compatible `/openai/v1` surface with the *deployment* name as `model`. Defaults and every tunable live in `src/data/AgentConfig.ts` (persisted by `settingsStore`, secrets in the Keystore).

**The model lives behind the proxy, and where it lives is not a setting.** `AWAAZ_SERVER_URL` in `AgentConfig.ts` is the single place the server URL exists; `loadSettings` forces `proxyBaseUrl` back to it on every launch, so a URL saved by an older build can never shadow it and there is no screen that edits it (`__tests__/settings.test.ts` pins this). `proxyBaseUrl` stays a settings field only so tests can drive both paths. The app then sends no Azure key, adding `x-awaaz-token` when one is in the Keystore — that token is the one model-related thing a user can type. `awaaz_server/` is the proxy: zero-dependency Node, key in its own `.env`, serving only `/v1/chat/completions` and `/v1/responses`. Settings has no Azure endpoint, deployment or API-key field at all; the direct-Azure code path still exists but is reachable only by emptying the constant.

The proxy **must forward Azure's status, error body and `Retry-After` verbatim**, because `postAdapting` discovers what a deployment supports by reading Azure's own 400s and retrying without the rejected parameter. Anything that tidies those up makes the app give up on a working deployment.

The server's hardening assumes **a tunnel, where every request arrives from `127.0.0.1`**: per-address rate limiting cannot work there, so there is a global cap too, and a wrong token is deliberately *not* a lockout (it would let anyone DoS the real testers). `AWAAZ_PROXY_TOKEN` is mandatory, `MAX_REQUESTS` is the hard ceiling on what a leaked URL can cost, and the budget is counted only after the token check so an unauthenticated caller cannot exhaust it. `usesProxy`/`requiresApiKey` in `AgentConfig.ts` are the two predicates that decide which credential, which error wording and which Settings fields apply.

The screen is read as a text tree. `request_screenshot` is the vision fallback and the only path that sends pixels, so prefer fixing the snapshot over reaching for it.

`RunMode` is `normal`, `dryRun` (plan and narrate, never touch another app) or `confirmEveryStep`. A new action must behave under all three.

`timings.ts` (`Stopwatch`) records per-stage milliseconds with the run and shows them in Logs; `backgroundSpike.ts` + `spikeLog.ts` are the measurement behind the headless-task bet — liveness, smoothness and reach while another app owns the screen — driven from Home/Debug.

### The React side

The screens are the only place React state is real: `statusStore` (zustand) holds permission and service state, and `useStatusSync`, mounted once at the root, re-reads it when Awaaz returns to the foreground (the user has just been in system Settings) and when the accessibility service binds. Android has no single change signal for these. Run progress still arrives through MMKV, not this store.

### The bridge

Adding a native method touches all of:

1. `src/native/specs/NativeAwaaz.ts`: codegen spec, so structured payloads are `UnsafeObject` and promises cannot resolve nullable strings
2. `src/native/types.ts`: the `NativeBridge` interface and real payload types
3. `src/native/AwaazNative.ts`: typed wrapper; the only thing the app imports, never the spec
4. `android/.../bridge/AwaazNativeModule.kt`: implements the generated `NativeAwaazSpec`
5. `__tests__/fakes/FakeNativeBridge.ts`

Native -> JS events go through `AwaazEventBus.kt` (DeviceEventEmitter) to typed `on*` subscriptions in `src/native/events.ts`, because the services hold no React context.

### Reading the screen

`UiTreeReader` keeps the `nodeId -> AccessibilityNodeInfo` map for the newest snapshot only; JS sees integer ids scoped to a `snapshotId`, and older ones fail with `STALE_SNAPSHOT`. `SnapshotBuilder` (filtering, node budget, password redaction) is Android-free behind `NodeSource` so JVM tests can drive it. Keep it that way: use `Bounds`, not `android.graphics.Rect`.

## Safety invariants

- Irreversible actions are staged and committed together after one confirmation. `SafetyPolicy` enforces this independently of the prompt, so on-screen text cannot talk it out of it. Do not move enforcement into the prompt.
- Missing, timed-out or undisplayable confirmation means nothing is committed.
- A commit requires the same app, mostly the same screen, the same field contents, the same price, and exactly one control with the staged identity.
- `type_text` with submit is allowed only in search or address fields: elsewhere the keyboard key may be Send.
- A spoken yes must consist only of yes-words and filler; a cancel word anywhere wins. A partial yes must stand for 700 ms. "Confirm" does not count while a screen reader is on, so TalkBack reading the button cannot confirm.
- In-call commands are whole phrases (`callCommands.ts`), never keywords.
- `describe_screen` sub-goals may not touch the phone, enforced in `SafetyPolicy`.
- The confirmation for a message or call is built from the screen (the saved name that is open, the text in the field), not from the model's description, whenever the contact is on screen.
- Commit keywords match whole words (Devanagari, Gurmukhi and other scripts fall back to substring, ignoring nukta); fix false positives in `BENIGN_PHRASES`.
- Password-like fields are listed with content withheld and never typed into.
- The API key lives only in the Keystore (`SecureStore`, via `getSecret`/`setSecret`), never in MMKV. Log through `src/util/logger.ts` and `AwaazLog`, which redact secrets.

## Conventions

- Deliberately unawaited promises are written `void promise();`.
- MMKV v4 API: `createMMKV({id})` and `remove(key)`. Jest uses `__mocks__/react-native-mmkv.js`, since the real package cannot load under Node.
- Record ambiguous design calls in `DECISIONS.md`, and read it before reversing one. `SECURITY.md` covers the threat model.

## Not built

Bluetooth mic routing. `AUDIT.md` is the state before the reliability work, not the current one.
    
- NEVER run `docker build`, `docker compose up --build`, or any Docker commands. Verify changes using local tests/linters only.

