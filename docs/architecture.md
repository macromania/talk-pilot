# Architecture

## Pieces

| Piece | File | Job |
| --- | --- | --- |
| Plugin manifest | `plugin.json` | Points Copilot CLI at `extensions/`. |
| Extension | `extensions/talk-pilot/extension.mjs`, `extension.json` | Registers `/talk` and `/shush`. `extension.json` declares them, so the extension starts only when you run one. |
| Pi extension | `pi/extension.js`, `package.json` (`pi.extensions`) | Registers the same commands and adapts Pi events, direct follow-up messages, notifications, and voice selection to the shared controller. |
| Controller | `extensions/talk-pilot/lib/controller.mjs` | Runs one conversation: audio, GPT-Live, hand-offs, read-out pacing, interruptions. |
| GPT-Live client | `extensions/talk-pilot/lib/live-client.mjs` | WebSocket to `wss://<resource>.openai.azure.com/openai/v1/live/sessions` with an Entra bearer token from `az`. |
| Read-out filter | `extensions/talk-pilot/lib/readout.mjs` | Turns streamed Markdown into speakable sentences and drops code, diffs, commands and URLs. |
| Transcript tracker | `extensions/talk-pilot/lib/turns.mjs` | Rebuilds the user's request from transcript fragments when GPT-Live hands it over. |
| Audio helper | `native/TalkPilotAudio.swift` | Echo-cancelled microphone capture, playback, speech detection, and the menu bar item. |
| Infrastructure | `infra/` | Foundry resource, Foundry project, `gpt-live-1.2` deployment, Foundry User role. |

## Flow

1. `/talk` loads the config, gets a token with `az account get-access-token --resource
   https://cognitiveservices.azure.com`, starts the audio helper, and opens a GPT-Live session
   with **client delegation**: GPT-Live does the talking and hands every real request to us.
2. Microphone audio (PCM16, 24 kHz, mono) streams to GPT-Live in 50 ms batches.
3. On `session.delegation.created`, the controller waits for the transcript to settle and takes
   the user's words since the previous hand-off. The event itself carries no text.
4. "stop", "cancel" and "never mind" stop the voice the same way the menu's Stop speaking does
   (see Interruptions). Nothing in talk-pilot calls `session.abort()`: Copilot's turn keeps
   running when you stop the voice or end the conversation. "continue" re-queues an interrupted
   read-out. Anything else is typed into the Copilot pane and submitted, which also answers a
   question or permission prompt Copilot has open: `rex send` and `rex send-key enter` in Rex,
   `cmux paste --force --submit` in cmux (a paste is taken literally, and `--force` lets it into
   open prompts, which cmux otherwise refuses), and `herdr pane run` in herdr. In any other
   terminal, the words go to `session.send()`; the SDK has no call that answers an open
   question, so they queue as the next message. `lib/terminal.mjs` picks the terminal: only the
   one that set `TERM_PROGRAM` counts (`rex`, `herdr`, or `ghostty` with cmux's variables),
   because pane variables leak. herdr panes inherit the variables of the terminal that runs herdr,
   and an app opened from a terminal inherits that terminal's, so cmux opened from Rex carries
   `REX_BLOCK`.
5. A hand-off without new words is answered quietly with `session.thinking.append`: GPT-Live
   often opens extra hand-offs right after one it already made, and answering those with
   "say it again" made it ask the user to repeat a request already in the pane.
6. Copilot's `assistant.message_delta` events feed the read-out filter. Finished sentences
   queue up and are sent to GPT-Live with `session.commentary.append`, tagged with the hand-off
   ID, one piece at a time. The next piece goes out only when GPT-Live hasn't spoken for 500 ms,
   playback has finished and the user isn't talking, so an interruption can drop what hasn't been
   spoken. Each piece is checked against GPT-Live's output transcript (or, without one, the
   amount of speech played). Sentences it skipped are sent again with
   `session.instructions.append`, the documented way to get exact wording, up to three tries in
   all.
7. Tool starts are sent as `session.thinking.append`, so GPT-Live can answer "what are you
   doing?" without saying them unprompted.
8. `/shush`, or saying "shush" or "stop listening", sends `session.close`, waits for
   `session.closed`, and stops the helper. The CLI holds slash commands until the agent's turn
   ends, so the spoken form is the one that works while Copilot is busy.
9. `/talk-voice` in Rex, cmux or herdr opens `voice-picker.mjs` in a split below Copilot. When
   the picker finishes, the split is closed and Copilot gets focus back. Moving to a voice
   plays its sample at once: each sample is rendered once by a short GPT-Live session, cached
   in `~/Library/Caches/talk-pilot/samples/`, and the neighbours of the selection are rendered
   ahead. The pane plays through the audio helper's playback-only mode (`--no-mic`). While it
   is open, an active conversation sends GPT-Live silence instead of the microphone, so the
   samples aren't heard as requests. Enter writes the choice to a result file the extension
   reads; the conversation then restarts with the new voice, because the voice is fixed at
   session start. In other terminals, Copilot's own picker is used and the chosen voice plays
   its sample afterwards.

## Pi integration

The Copilot entry point remains separate: Pi's package manifest loads only `pi/extension.js`,
so Pi never imports the Copilot SDK. The adapter maps Pi's `text_delta` updates and finalized
assistant messages to the controller's stream interface, using a distinct ID for each message
to avoid reading the final text twice. Thinking, tool calls, and tool results are not read.
User-message starts clear old read-outs; tool starts provide quiet progress notes to GPT-Live.

With `input.method: auto`, Pi uses `pi.sendUserMessage()` even in Rex, cmux or herdr: the
controller's `#inputTerminal()` skips pane typing for a host whose session sets
`inputMethod: "sdk"`, while `#terminal()` still opens the `/talk-voice` picker in the pane. Busy
requests use `deliverAs: "followUp"`, so they wait without aborting ongoing work. Spoken text
does not expand into slash commands. During manual compaction or tree navigation, requests are
rejected with a visible error asking the user to repeat them afterwards; a missing model is
reported too. Pi returns no delivery acknowledgement, so these guards cover known rejection
states rather than guaranteeing delivery. Setting `input.method` to `rex`, `cmux` or `herdr`
still opts into pane typing. Pi's `/shush` command works while busy. Shutdown, reload, and
session replacement await voice cleanup without exiting Pi or aborting its agent. The audio
helper, menu bar, Azure config, read-out filtering, and voice picker are shared with Copilot.

## Interruptions

The helper runs speech detection on the echo-cancelled microphone signal. When you start
talking while audio is playing, it drops its playback queue itself (about 10 ms) and reports
`barge_in`. The controller then mutes late audio for 350 ms and pauses the read-out: what
wasn't spoken, and anything that streams in afterwards, waits until you say "continue". A new
request or a new Copilot turn discards it. GPT-Live stops talking on its own because it hears
you.

Stop speaking from the menu doesn't involve your voice, so GPT-Live doesn't stop on its own;
saying "stop" takes the same path. GPT-Live has no event that cancels speech, so the
controller flushes playback, drops GPT-Live's audio, and sends `session.instructions.append`
asking it to stop without acknowledging. In testing it went quiet within one to three seconds.
The dropped audio stays dropped until GPT-Live has been quiet for 1.5 seconds; its pauses
between sentences are shorter. "continue" waits for the same quiet, so the rest is never read
over the end of the stopped piece.

## Menu bar

With `--status-item`, the helper runs as an AppKit accessory app (no Dock icon) and shows an
`NSStatusItem`: a template image of the brand mark, so macOS tints it for light and dark menu
bars. The controller starts it with this flag in a conversation only, not for voice samples or
the picker. Clicks are reported on stderr as `{"event":"menu","action":...}` with the actions
`mute`, `unmute`, `stop-speaking`, `continue`, `voice` and `end`. The controller sends the state
back in an `S` frame on stdin (`muted`, `speaking`, `reading`, `canResume`, `voice`) whenever it
changes; the helper redraws the icon and enables the items that apply. Muting sends GPT-Live
silence instead of the microphone, so its session keeps its timing, and the helper ignores
barge-in while muted. The mute survives the restart that a voice change does; a new `/talk`
starts unmuted.

Each `/talk` gets a run number. `/shush` bumps it, so callbacks and hand-offs still in flight
from an old session do nothing. `/talk` waits for a running teardown before it starts.

## Findings

These cost time to discover; keep them in mind when you change the code.

- **Voice processing on macOS fails with -10875 by default.** With
  `setVoiceProcessingEnabled(true)`, `AVAudioEngine.start()` fails in `kAUInitialize` of the
  output node as soon as a player node feeds the main mixer. Connecting the main mixer to the
  output node with a **mono** format at the hardware rate fixes it. The input node then reports
  9 channels at 48 kHz; the cleaned voice is channel 0 (`converter.channelMap = [0]`).
- **Echo cancellation is effective.** A tone played by the helper came back at about -82 dBFS
  with voice processing on, and -31 dBFS without it (enough to trigger a false interruption).
  Speech from another app during playback still triggers `barge_in`.
- **Playback completion needs `.dataPlayedBack`.** The default `scheduleBuffer` completion
  fires when the player has consumed the data, before it is heard. With `.dataPlayedBack`, a
  one-second clip reports idle after about 1.04 s.
- **The Foundry account takes one child write at a time.** Creating the project and the model
  deployment in parallel fails with `RequestConflict`, so the project `dependsOn` the
  deployment.
- **Node's built-in `WebSocket` drops the `Authorization` header**, so the handshake fails with
  401. The `ws` package sends it; it is vendored in `extensions/talk-pilot/vendor/ws` because
  plugins install by cloning, without `npm install`.
- **Azure's GPT-Live session config is strict** and rejects unknown fields. Optional fields
  (`input`, `speech_eagerness`) are sent only when set.
- **Commentary may be paraphrased.** `session.commentary.append` is designed for results that
  GPT-Live says in its own words. Verbatim reading relies on the session instructions.
  `session.output_audio.fixture.play` plays exact audio, but it mutes the microphone while it
  plays, which would break interruptions.
- **GPT-Live can accept commentary and not speak it.** With room sound on the microphone just
  before a reply arrived, it acknowledged the reply and stayed silent for 40 seconds. In clean
  tests both commentary and instructions were read word for word, so the fix is to check and
  retry, not to switch channels.
- **GPT-Live sends output audio all the time.** For the whole session it streams 100 ms of audio
  every 100 ms. While it isn't speaking that audio is -80 dBFS or quieter (mostly digital
  silence); its speech is -55 dBFS or louder, with pauses down to about -70 dBFS. Counting every
  audio event as speech meant GPT-Live never looked finished, so no reply was read after the
  first hand-off. Only audio at -60 dBFS or louder (`SPEECH_DB` in `lib/audio.mjs`) counts as
  speech. Up to 1 s of quieter audio after speech still plays, to keep pauses between sentences;
  the rest is not played, so the helper reports idle between replies.
- **Azure accepts 38 of the 48 documented voices.** The newest ones (`yaz`, `orkun`, `aabha`,
  `yomna`, `nader`, `senda`, `lino`, `sandeul`, `bailin`, `tanyang`) fail with
  `invalid_voice_session_request`. `lib/voices.mjs` lists the accepted ones.
- **Extension commands can't declare argument suggestions.** The manifest accepts only `name`
  and `description` for a command, so `/talk` can't list `voice` under it the way `/settings`
  lists its keys. `/talk-voice` is a separate command so it appears when you type `/talk`.
- **Copilot's picker reports only the final choice.** `session.ui.select` has no event for
  moving the selection, which is why the voice picker is its own pane.
- **Hand-offs carry no text.** `session.delegation.created` has only an ID and `offset_ms`;
  the request comes from `session.input_transcript.delta` fragments, which can arrive after the
  hand-off.
