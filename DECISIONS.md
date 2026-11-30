# Decisions

Every ambiguous call made while building Awaaz, with the reasoning. Newest milestone last.

## Milestone 1 — scaffold, bridge, background spike

### React Native version and architecture

**Bare React Native 0.88.1 (CLI), New Architecture, no Expo.**

The brief allowed classic native modules "if not every dependency supports the New
Architecture". That choice no longer exists: React Native removed the legacy architecture
in 0.82, so 0.88 is bridgeless-only. `newArchEnabled=true` stays as the template set it.

Consequences accepted:

- Our native module is a real **codegen TurboModule** (`src/native/specs/NativeAwaaz.ts` →
  generated `NativeAwaazSpec` in `com.awaaz.app.spec`), not a `@ReactMethod` module.
- The app compiles C++ (NDK 27.1.12297006 + CMake 3.31.6) on every clean build.

### Codegen types vs. real types

Codegen only carries primitives and loose objects, so the spec uses
`CodegenTypes.UnsafeObject` for structured payloads and the hand-written wrapper
`src/native/AwaazNative.ts` casts them to the real interfaces in `src/native/types.ts`.
Everything in the app imports the wrapper, never the spec. The agent depends on the
`NativeBridge` **interface**, so it can be tested against `FakeNativeBridge`.

Promise results cannot be nullable strings in codegen, so `getSecret` resolves
`{value: string | null}` natively and the wrapper unwraps it.

### Events: `DeviceEventEmitter`, not codegen `EventEmitter<T>`

Native events are emitted with `ReactContext.emitDeviceEvent` through
`bridge/AwaazEventBus.kt` and consumed by `src/native/events.ts`. Codegen's typed
`EventEmitter<T>` would need the module instance to be reachable from the accessibility
service, the overlay and the foreground service — all of which hold no React context. The
event bus holds a weak reference to the context instead, and drops events (with a log)
when the JS runtime is gone, which is exactly the behaviour the native side needs. Type
safety is preserved where it matters: `events.ts` exposes typed `on*` subscriptions.

### Secret storage: hand-rolled Keystore AES-GCM, not `androidx.security:security-crypto`

Jetpack Security Crypto (`EncryptedSharedPreferences`) is deprecated upstream and spent
years at alpha. `security/SecureStore.kt` instead keeps an AES-256-GCM key in the Android
Keystore (hardware-backed where available) and stores `base64(iv || ciphertext)` in a
private `SharedPreferences`. ~90 lines, no extra dependency, no deprecation. A decryption
failure (Keystore key invalidated by a device restore or lock-screen change) clears the
entry so the user is asked for the key again rather than hitting a hard error.

`setUserAuthenticationRequired(false)`: the agent runs while the user is inside other
apps, so it must reach the key without a biometric prompt.

### Service topology

Two services, not one:

- `AwaazForegroundService` — the user-visible foreground service. Owns the notification
  (with the Stop action), the wake lock, and the microphone foreground-service type.
- `AwaazAgentHeadlessService` — a `HeadlessJsTaskService` hosting `AwaazAgentTask`.

The foreground service starts **first**; an app with a running foreground service may then
start further services, so the headless service needs no notification of its own and the
user sees one notification per run. The manifest declares `microphone|specialUse` but the
microphone type is only claimed at `startForeground` time when `RECORD_AUDIO` is actually
granted — claiming it without the permission makes Android 14+ reject the start outright.

`timeout = 0` and `isAllowedInForeground = true` on the task config: an agent run
legitimately lasts minutes, and a run started from Awaaz's own Home screen should behave
exactly like one started from another app.

### minSdk 26, targetSdk 36, compileSdk 37

The template shipped minSdk 24; raised to 26 as the brief asked. API 26 has no typed
foreground services, so `startForeground` is branched on `Build.VERSION.SDK_INT >= Q`.

### Package visibility: targeted `<queries>`, not `QUERY_ALL_PACKAGES`

`open_app` resolves user-spoken app names ("WhatsApp", "Uber") against launchable
packages, which needs the launcher intent query but nothing broader. `QUERY_ALL_PACKAGES`
is a Play-restricted permission and would be rejected as over-broad for a side-loaded
hackathon build.

### `ScreenSnapshot` is incremental

Milestone 1's `getSnapshot` returns window identity (`packageName`, `activityHint`),
counts of relevant/total nodes, `limited`, and the timestamps the spike needs. The compact
per-node listing the LLM reasons over — ids, text, flags, bounds, the private
`id -> AccessibilityNodeInfo` map and password redaction — is Milestone 2's deliverable,
added to the same type. The bridge therefore grows milestone by milestone rather than
landing as a wall of unimplemented methods.

### Storage: `react-native-mmkv` v4

v4 exposes `createMMKV({id})` rather than `new MMKV()`, and `remove(key)` rather than
`delete(key)`. It is built on Nitro modules, so `react-native-nitro-modules` is an
explicit dependency. Its own Jest mock sits behind a top-level native import that cannot
load under Node, so `__mocks__/react-native-mmkv.js` provides an in-memory stand-in with
the same semantics.

MMKV (not AsyncStorage) because the agent writes from the Headless JS task while the UI
reads from the React runtime; a synchronous, memory-mapped store is visible to both
without a round trip. That is exactly how the spike reports its progress to the Home
screen.

### iOS removed

The brief is Android-only and every capability depends on Android APIs. `ios/` and
`Gemfile` were deleted rather than left to rot.

### Lint gate

`no-void` is configured with `allowAsStatement: true`: `void somePromise();` is Awaaz's
explicit marker for a deliberately unawaited promise. `npm run lint` runs with
`--max-warnings=0`, so warnings fail the gate.

## Milestone 2 — UI tree reader

### The filtering logic is Android-free

`SnapshotBuilder` is a pure object that walks a `NodeSource` interface, and
`AccessibilityNodeSource` adapts the real `AccessibilityNodeInfo` at the edge. The rules
that decide what the LLM can see are the highest-leverage logic in the native layer — a
node wrongly dropped is a step the agent cannot take, a password wrongly kept is a secret
in a prompt — so they are driven by hand-written trees in `SnapshotBuilderTest` rather than
by whatever a device happened to render.

This is also why `Bounds` exists instead of `android.graphics.Rect`: the stubbed Android
classes available to a JVM unit test cannot carry values, so a `Rect` in the testable layer
would make these tests impossible to write.

### Node budget: priority-ordered, document-ordered output

A dense screen can expose thousands of nodes and every one costs tokens. When the list
exceeds `maxNodes` (default 150) the lowest-priority nodes are dropped, scored by:

- what the agent can do with it (editable > clickable/checkable > long-clickable >
  scrollable > text > description),
- whether it is actually on screen (+100 — by far the biggest term, because content
  scrolled out of view is rarely the next thing to tap),
- focus (+25), having a label at all (+10), being disabled (−30).

Survivors are re-sorted into document order and renumbered from 1, so the list still reads
top-to-bottom the way the screen does.

### Structural wrappers collapse, children reparent

Nodes that are neither actionable nor readable are not listed, and their children are
attached to the nearest ancestor that *was* listed. `parentId` therefore always points at
a node the agent can see, which is what makes it useful for reasoning about grouping.

### Password detection is wider than the platform flag

`isPassword` is authoritative when set, but plenty of apps forget it. An editable field
whose resource id, hint or description mentions `password`, `passwd`, `passcode`, `pin` or
`otp` is treated the same way: the field still appears (so the agent knows it exists and
can ask the user) but its text and description are withheld entirely rather than truncated.
False positives cost a little context; false negatives leak a password into a cloud prompt.

### Snapshot handles: newest only

`UiTreeReader` keeps the `nodeId -> AccessibilityNodeInfo` map for exactly one snapshot.
Taking a new one releases the previous handles, and the service disconnecting releases them
too. An action quoting an older `snapshotId` therefore resolves to nothing and becomes
`STALE_SNAPSHOT` in Milestone 3 — rather than tapping whatever has since moved into that
position, which is the failure mode that makes UI automation dangerous.

### `activityHint` is a best guess

Accessibility services cannot see the current activity name. The hint falls back through
the active window's title, then the root view's resource id, then its class name. It is a
label for the planner's benefit, never something to branch on.

### Debug screen is `__DEV__`-only

It is registered in the navigator behind `__DEV__`, because it displays the contents of
other apps' windows. It also offers a delayed capture: reading Awaaz's own screen tells you
nothing, so the countdown lets you switch to the app you actually want to inspect.

## Milestones 3–8 — actions, brain, voice, trigger, overlay, logs

Built in one pass at the user's request, in dependency order. Notable calls:

### `stage_action` is enforced, not merely requested

The system prompt tells the model to stage irreversible actions rather than perform them.
That is necessary but not sufficient — a model that forgets would send the message anyway.
So `SafetyPolicy.evaluate` independently inspects the node a `click` targets, and if the
label reads like a commit ("Send", "Pay", "भेजें"), the tap is converted into a staged
action and the model is told what happened. The prompt and the policy are two independent
chances to catch the same mistake, and the policy is the one that cannot be talked out of
it by on-screen text.

### Commit keywords match whole words, not substrings

"Sender" and "Addendum" contain "send". Word-boundary matching keeps the rule predictable;
Devanagari has no ASCII word boundaries, so non-Latin keywords fall back to substring
matching, which is safe in that direction. A `BENIGN_PHRASES` list suppresses the obvious
false positives — "Order history", "Payment methods", "Send feedback".

### The confirmation re-finds its button

A staged action stores the node it would tap, but the screen has usually moved by the time
the user confirms. The commit therefore re-reads the screen and matches the control by
label against the model's own `howToCommit` string, only using the stored node id when the
snapshot is still the same one. Tapping a remembered coordinate after a screen change is
exactly the failure mode that makes UI automation dangerous.

### The volume trigger never eats a single press

`onKeyEvent` returns `false` for everything except the press that *completes* a double or
triple. A single press always reaches the volume control. The first press of a double press
does move the volume one notch — accepted deliberately, because a trigger that swallowed
volume presses to stay tidy would be far more annoying than a brief blip.

Triple press stops a run, which is why `DoublePressDetector` tracks a window rather than a
pair.

### Actions resolve, model failures throw

An action that fails (`NOT_ACTIONABLE`, `STALE_SNAPSHOT`) resolves with
`success: false` — the agent must read it and choose differently, which it cannot do with
an exception. A model failure throws `LlmError`, because no amount of agent reasoning
fixes a bad API key. The bridge mirrors this: `action()` resolves, `guard()` rejects.

### Loop detection on failure signatures

Three identical `action:errorType` signatures in a row ends the sub-goal. Keyed on the
signature rather than a step count so an agent making genuine progress is never cut off,
while one tapping the same dead button is stopped after three tries instead of twenty.

### One JS runtime for triggers, another for the run

`useTriggerListener` runs in the UI runtime, which is alive whenever Awaaz's process is.
It receives the trigger and immediately hands the actual work to the Headless JS task, so
the run survives the user switching apps. This is why the run reports progress through
MMKV and the overlay rather than through React state.

### Overlay first, then the service

`startRun` shows the overlay before starting the foreground service, every time. An app
with a visible overlay window may start a foreground service from the background; without
that ordering, a trigger pressed inside another app would be refused on Android 12+.

### Auth style is discovered, then remembered

The v1 endpoint wants `Authorization: Bearer`, classic Azure endpoints want `api-key`.
`AzureLlmClient` tries Bearer, falls back to `api-key` on 401, and remembers which worked
for the rest of the session — so the fallback costs one extra request once, not on every
call. **On this deployment, Bearer worked.**

### Both token caps are sent

`max_tokens` and `max_completion_tokens` both go in every request. Deployments disagree
about which they accept, and sending both lets the same client work against a reasoning
model and a classic chat model without a setting for it.

### Run history is the product's memory

Every run is recorded with its plan, its gathered facts and every action with its result,
kept on-device (40 runs) and never uploaded. A run happens inside other apps while the user
is watching them, so afterwards is the only chance to understand what the agent did — which
makes the log a feature, not a debugging aid.

### `Clipboard` from react-native core

Deprecated upstream but still exported in 0.88 and sufficient for "Copy as text". Adding
`@react-native-clipboard/clipboard` would mean another native dependency for one call.

## Reliability, scenarios and accessibility

### New tool: `system_control`

Torch, volume and Quick Settings cannot be reached with the earlier tools: no app screen
exposes them, and a swipe from the top edge needs coordinates the model is not given. One
enum-argument tool covers them, containing only reversible controls, so nothing in it needs
staging. Torch and volume read their state back. Wi-Fi only opens its settings screen, because
Android 10+ forbids apps from switching it.

### `takeScreenshot` is a bridge method, not a tool

`request_screenshot` already existed and claimed to attach a picture. It now does. It refuses
when the screen has a password field.

### Success is checked, not claimed

Each sub-goal has a `kind` with a code-side criterion. Three unproven claims fail the sub-goal.
Any sensitive sub-goal needs something staged before it may be called done: otherwise a model
can report "sent" having prepared nothing.

### Supersedes: "The confirmation re-finds its button"

Matching a label on whatever was in front could tap Send in another chat. The commit now also
requires the app, half of the staged labels, the exact field contents, any price named in the
description, and a unique control. An ambiguous match commits nothing.

### Submit only in search fields

The IME action is Send in many chat apps, so it was a way past staging. Unknown fields are
refused; the model can always tap a button instead, where the policy sees it.

### Phone apps: every row is a commit

Dialers call from list rows, so everything but navigation is staged there. Contacts is the
recommended route because it has a separate Call button.

### Starting from a blocked app

A run typed on Home starts with Awaaz in front, and Awaaz is on its own blocklist. The loop
presses Home once per sub-goal rather than exempting itself. Its screen is never sent to the
model. Read-only sub-goals do not leave; they refuse.

### Permission prompts are backed out of

Never granted, and never answered "Don't allow" either, since two denials are permanent.

### Supersedes: "Both token caps are sent" and "Auth style"

Many deployments reject the pair. `max_completion_tokens` is sent, and `max_tokens`,
`temperature` and `parallel_tool_calls` adapt on a 400 that names them. `api-key` is tried
before `Bearer`.

### Voice yes is strict

A refusal word anywhere means no; a yes must be nothing but yes-words. "Confirm" is excluded
because it is the button's label and TalkBack may read it into the microphone.

### Spoken stop is a chain of short sessions

Android has no continuous recogniser. It is suspended while Awaaz speaks, so it cannot hear
itself, and is off for typed runs. It can be turned off because it may pause media.

### Volume presses are consumed whole

Consuming only the release left the system believing the key was held. The gesture window is
now the gap between presses, so a slow triple press still stops.

### Reply language falls back to Hindi

When no voice exists for the language, the model is told to reply in Hindi: Punjabi text in a
Hindi voice is noise. Fixed sentences exist in English, Hindi, Hinglish and Punjabi; other
languages hear the fixed ones in Hindi.

### Cloud STT and Bluetooth mic hidden

Neither is implemented, so Settings no longer offers them.

### Tools on reasoning deployments

`gpt-6-luna` passed chat and vision but returned 400 for tools. Some reasoning models refuse
function tools on `/chat/completions` unless `reasoning_effort` is `none`. The client sets that
only after such a refusal, and moves tool requests to `/responses` (with `store: false`) if it is
refused again. What a deployment refuses is remembered for the life of the process.

A 400 that merely mentions a tool no longer claims the model cannot call tools. Azure's own
reason is shown in Settings only; logs carry just its code and field, because the text can echo
request content.

## Calls, loops, bubble, confirmation, streaming speech, Docker

### Why voice failed during calls, and what replaces it

Android lets an accessibility service record during a call. `SpeechRecognizer` records in the
recogniser's process, which is not one, so it received silence. Awaaz now records and hands the
audio over (`EXTRA_AUDIO_SOURCE`, Android 13+, or Vexyl). Each source is listened to for 400 ms
and rejected if every sample is exactly zero, because a silenced client reads successfully.

### Mute before capture, never the other way round

If the call cannot be muted nothing is recorded and the buttons appear. Muting may silence our
own capture too on some hardware; the probe runs after muting, so that shows up as case B. An
unmuted attempt is deliberately not made: the other person hearing the command was the bug.

### In-call commands skip the planner and confirmation

"Cut the call" is not on the irreversible list, and a user on a call cannot answer a
confirmation. Only whole phrases match, so a sentence that mentions cutting the call does
nothing. Ending uses the call screen's button, then the headset-hook action, which is sent only
while a call is active: during ringing it would answer.

### Two things may expand the bubble

Issue 3 allowed only the confirmation; Issue 1 asked for in-call buttons. Both are kept, and
nothing else.

### The one-pixel anchor

The bubble is an accessibility overlay. Android 15+ accepts only a visible *application* overlay
as grounds for starting a foreground service from the background, so an invisible one-pixel one
is shown with it. The bubble is made untouchable while a gesture is injected.

### Supersedes: "Voice yes is strict"

"Confirm" and pairs such as "kar do" now count. TalkBack could read the Confirm button aloud, so
while a screen reader is on "confirm" alone does not. The causes of the missed answers: that
exclusion, partials ignored, events without session ids (a cancelled session's late error ended
the next one), and the microphone closing for good after three failures while the card stayed
up. Silence and faults now reopen it for 45 s from the end of the question; a second unclear
answer ends with nothing committed.

### Loops

Guarded in code because the model cannot see them. Screens are compared with digits removed. A
submitted query is never retyped. Escalation: tell, tell, scroll, back, relaunch, give up.
Sensitive sub-goals are never backed out of or relaunched, since that could lose a draft.
Getting stuck does not trigger a replan.

### Fewer model calls

The planned app is opened without asking, results are picked and playback recognised in code,
and one replan is allowed instead of two. Opening and picking still pass SafetyPolicy.

### Supersedes: "Spoken stop is a chain of short sessions"

It now keeps listening while Awaaz speaks. A stop at the end of the transcript counts then,
unless Awaaz's own sentence contains a stop word. It is off during calls, where it would hold
the user on mute.

### Vexyl is an adapter with no protocol

No documentation was provided, so none was assumed. `configured: false` makes the engine report
itself unavailable and Android is used. Audio comes from Kotlin as events; the socket is in
TypeScript, so the protocol can be filled in without a native rebuild. Connection errors are not
logged because they can contain the URL, and the URL may carry the key.

### Docker mounts a list of paths

Sources are mounted read-only, path by path, and copied inside. `.env` is absent rather than
ignored. The image build context is only `docker/`, so no source or secret can enter a layer.

## Language

### No setting; every run starts over

A setting is wrong for anyone who speaks more than one language, and someone who cannot read the
screen cannot fix it. `runLanguage` lives for one run. Before the user has spoken there are no
words to go by, so the phone's own language is used for that and nothing else.

### How the language is found

| Option | Verdict |
| --- | --- |
| VEXYL-STT | Cannot detect: the language is an input, `lang` in the result echoes it, an unknown one becomes Malayalam. No English. Good at Indian languages once told which |
| Azure transcription | Not used. Its v1 endpoint could not be confirmed in Azure's reference, and OpenAI lists that API and its models for shutdown on 26 February 2027 |
| Android, told one locale | Used. `hi-IN` copes with Hinglish and Indian English. Empty or unsure (below 0.4): asked again once, in the detected locale or `en-IN`. The surer answer wins |
| Android 14+ language detection | Requested as a hint. Optional for recognisers, may do nothing. Mid-sentence switching is not requested: without that model it fails the session |
| The words themselves | First guess, from script and common words |
| The planner | Decides. A Hindi recogniser writes spoken English in Devanagari, which only meaning can undo |

Cost: the retry asks the user to speak again. Replaying the audio into a second recogniser would
avoid that, but whether recognisers accept supplied audio is still unproven on the device.

### Act in English is enforced, not requested

The planner's output is checked; a wrong script or an altered message is sent back once with the
reason, then transliterated. At the keyboard, `typing.ts` replaces non-Latin search text with the
planned query whatever the model typed. Titles are the planner's job: transliteration would make
"despasito" of डेस्पासिटो, and is only the last resort.

### Messages are verbatim

`messageBody` must consist of words the user said, unless they asked for a translation. If the
model then types something else in a message field, the body is typed instead.

### The confirmation is built from the screen

For messages and calls it names the saved contact that is open and quotes the field, rather than
repeating the model's account. If the named contact is not on screen, no recipient is claimed and
the model's description, which is about that screen, is used.

### A held-back tap reads out the user's own sentence

Goals are English now, so the sub-goal can no longer be read to the user.

### Voice per sentence

Chosen from the script of each sentence, since a Tamil run mixes the model's Tamil with Awaaz's
own English. Languages without a table get English (southern and eastern) or Hindi sentences.

### Supersedes: "Vexyl is an adapter with no protocol"

The protocol now follows the owner's LiveKit plugin, checked against the server. Awaaz connects
to the server directly. LiveKit is not involved: the plugin runs inside a LiveKit Agents worker on
a server and receives audio from a room, while the phone already has the audio. Going through a
room would add a LiveKit server, a native SDK and a hop, and WebRTC would take the microphone
during calls, where Awaaz must record for itself.

`final` is treated as part of the sentence, not its end: the server ends a segment after 0.6 s,
and people pause longer than that. Awaaz's own gate (0.8 s) ends the utterance. The server's
timing counts frames as 100 ms each, so frames are cut to exactly that.

The address must be `wss://`, or `ws://` to the phone itself or a private network.
