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
