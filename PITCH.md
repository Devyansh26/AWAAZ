# Awaaz

**An advanced, voice-first AI companion that operates your smartphone apps and executes
complex multi-step workflows through natural, hands-free conversation.**

---

## The pitch

India has a billion voices, yet interacting with mobile technology remains surprisingly
tedious. Whether you are a busy professional multitasking on the go, a gig worker managing
multiple service apps, or a student jumping between tabs, everyday digital life is bogged
down by friction: endless tapping, navigating nested menus, deciphering changing UI
layouts, and typing on cramped screens.

Our product, Awaaz, is a voice-first AI companion designed as Google Assistant or Siri on
steroids. Instead of forcing users to manually hunt through apps, Awaaz lets anyone speak
naturally, in regional languages, Hinglish, or casual conversational flows, to get things
done instantly.

When you say, "Book a cab to the airport, check if my flight is on time, and text my
manager that I'm leaving," Awaaz doesn't just launch apps. It leverages an advanced
intent-planning engine to execute multi-step workflows across disparate applications
autonomously. It opens the ride-hailing app, inputs the destination, verifies details,
checks flight status, drafts the message, and asks for a single confirmation tap before
dispatching.

Voice is the ultimate interface because conversation is frictionless. Awaaz strips away UI
clutter, transforming your smartphone from a maze of apps into a proactive, intelligent
agent that handles the heavy lifting across your entire device.

---

## How it works

Awaaz is not an integration play. It has no API deals, no app partnerships and no
per-app scripts. It operates your phone the way you do — by looking at the screen and
touching it — which is why it works with apps that never heard of it.

### 1. You trigger it, from anywhere

Double-press Volume Down from any screen. No wake word, no unlocking, no finding an app.
A Quick Settings tile, a floating button and an in-app button do the same thing, and a
text box on Home runs a task without voice at all.

### 2. It hears you in the language you actually speak

Speech goes through a pluggable `SttEngine`: on-device Android recognition by default
(free, private, works offline where the device supports it), or an Azure transcription
deployment when Hinglish and regional accents need the extra accuracy. Default locale is
`hi-IN`; code-mixed input is expected, not tolerated. Awaaz replies — spoken and on screen
— in the language you used.

### 3. It plans before it acts

One LLM call turns "book a cab, check my flight, text my manager" into an ordered list of
sub-goals, each with a target app, its dependencies, and a flag for whether it does
something irreversible:

```
[1] Book cab to airport          → ride app        sensitive
[2] Check flight status          → browser         depends on nothing
[3] Text manager "leaving now"   → messaging app   sensitive, depends on [2]
```

That plan goes straight onto a native overlay as a checklist that ticks off as the run
proceeds, so you can watch it work instead of wondering what it is doing. If a sub-goal
fails or the screen is not what the plan assumed, the agent replans mid-run rather than
grinding against a dead end.

### 4. It reads the screen, acts, and verifies — one step at a time

For each sub-goal, Awaaz runs an observe-act-verify loop. Android's accessibility service
hands it the UI tree; `UiTreeReader` compacts that into a capped, token-cheap snapshot of
only the nodes that matter — what is clickable, editable, scrollable, and what text is
actually on screen. The LLM sees the snapshot and returns exactly one tool call
(`click`, `type_text`, `scroll`, `open_app`, …). Awaaz executes it, reads the *next*
snapshot to confirm it worked, and moves on. If the screen did not change, it tries a
different approach.

Facts picked up along the way — the fare, the driver's name, the flight status — go into a
shared scratchpad that travels with the run. That is what lets sub-goal [3] write
"flight is on time" into a message: it learned it in sub-goal [2], in a different app.

### 5. Nothing irreversible happens without you

This is the part we care most about. Awaaz prepares sensitive actions right up to the
point of no return — cab booked but not confirmed, message typed but not sent — and then
**stops**. It verifies from the screen that what is staged is actually correct, then shows
one native confirmation card and reads it aloud:

> "Cab to the airport, ₹420, arrives in 4 minutes. Message to Rahul: 'Leaving now, flight
> is on time.'"

One tap commits everything, in order, with each step verified. Cancel leaves every app
exactly as it is. Sending, posting, booking, paying, deleting, installing and granting
permissions always go through this gate — detected by keywords in English and Hindi, by
package (banking and UPI apps are blocked outright), and by the planner's own judgement.

A Stop button lives on the overlay and in the notification for the whole run, and it
cancels in-flight LLM requests immediately.

### Under the hood

React Native and TypeScript for the brain and the screens; Kotlin for everything that
touches Android. They meet at one typed bridge, and node handles never cross it — JS only
sees integer ids scoped to a snapshot, so an action aimed at a screen that has already
moved on is rejected instead of tapping the wrong thing. The agent loop runs in a Headless
JS task hosted by a foreground service, because a run happens while *other* apps own the
screen. The overlay is built from native Android Views for the same reason.

The LLM is Azure OpenAI via its OpenAI-compatible API, with function calling, zod-validated
tool arguments, one tool call per step, and a screenshot-based vision fallback for screens
that expose no readable nodes.

Full architecture in [README.md](README.md).

---

## Honest limitations

We would rather tell you these than have you find them in the demo.

**Some screens are invisible by design.** Banking apps, payment sheets and most
authentication screens set `FLAG_SECURE`, which blocks both the accessibility tree and
screenshots. Awaaz detects this and asks you to finish by hand. It also never reads or
types into a password field — enforced in Kotlin, not just in policy — so it cannot log
you in anywhere.

**Games, Flutter and canvas apps are hard.** They render to a single surface with no node
tree. Vision can sometimes read them, but there is nothing to tap by id, so only
coordinate taps remain and those are brittle across screen sizes.

**Third-party UIs change.** Reading the screen adapts far better than a hard-coded script,
but an app that redesigns its checkout flow can still derail a run. This is the structural
trade-off of working without integrations.

**The planner is not deterministic.** The same sentence can take a different route on two
runs. Low temperature, loop detection, step caps and a capped snapshot keep it bounded,
and every run ends in an explicit terminal state with a visible message — but it is not a
macro recorder and does not pretend to be.

**OEM power managers fight background work.** Xiaomi, Oppo, Vivo and Samsung will freeze a
long run unless Awaaz is exempted. Onboarding deep-links to the right settings and names
the OEMs that need autostart, and the background-execution spike on Home measures whether
the loop actually survives on *your* device rather than assuming it.

**The API key sits on the phone.** Keystore-encrypted, redacted from every log — but a
rooted device can still extract it. For real deployment, Awaaz supports a `proxyBaseUrl`
so the key lives on a server instead. See [SECURITY.md](SECURITY.md).

**Screen content goes to the LLM.** Per step, Awaaz sends your command and a compacted
description of the current screen to Azure OpenAI. That is inherent to using a cloud model,
and it is why on-device STT is the default — so your voice, at least, need never leave the
phone. There is no telemetry, no analytics and no account.

**Prompt injection is a live risk.** Awaaz reads screen text and then acts, so a hostile
page can try to issue instructions. The system prompt treats all screen content as data,
tool calls are schema-constrained, and — the real defence — anything irreversible still has
to get past a human reading a card that says what will actually happen.

**Latency is real.** Each step is an LLM round trip. A three-app workflow takes tens of
seconds, not milliseconds. Compacted history and a capped snapshot keep it as fast as a
cloud model allows, and the overlay narrates progress so the wait is legible rather than
mysterious.

---

## Build status

Awaaz is built in eight milestones; see the table in [README.md](README.md) for exactly
what is implemented today. The architecture's single biggest risk — whether a JavaScript
agent loop can keep reading the screen while another app is in the foreground — was
measured first, not assumed, and the measurement ships in the app.
