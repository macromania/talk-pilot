<h1 align="center"><img src="assets/brand/social-preview.png" alt="talk-pilot. Stop reading the stream. Start talking to Copilot CLI. Mute, Stop, Continue and End controls beside a two-channel scope: CH1 is you, CH2 is Copilot." width="100%"></h1>

Talk to GitHub Copilot CLI instead of typing, and listen to its replies instead of reading them.

talk-pilot is a Copilot CLI plugin. `/talk` opens a voice conversation with **GPT-Live** on your
own Azure resource, signed in with your current `az login`. When you ask for something, your
words go into Copilot: typed into the Copilot pane in Rex, cmux or herdr, or sent to the session
directly in any other terminal. While Copilot streams its answer, GPT-Live reads it aloud. Talk over it to
interrupt, or use the menu bar icon to mute your microphone or stop the voice. Copilot keeps
working either way. `/shush` ends the conversation.

<p align="center"><img src="assets/screenshots/conversation.jpg" alt="A Copilot CLI session in Terminal. talk-pilot reports that it is listening with the marin voice. The spoken request &quot;In two sentences, what does this repo do&quot; was typed into Copilot, and Copilot's two-sentence answer is on screen while GPT-Live reads it aloud. The talk-pilot icon is in the menu bar." width="800"></p>

Above, the request was spoken, not typed. talk-pilot put it into Copilot, and GPT-Live read the
answer aloud as it streamed in.

```
you ──mic──► echo-cancelling audio helper ──► GPT-Live (Azure) ──► speakers
                                                   │ hand-off
                                                   ▼
                    typed into the Copilot pane → streamed reply
                                                   │ prose only, no code
                                                   ▼
                                   GPT-Live reads it aloud
```

## What you can say

| Say | What happens |
| --- | --- |
| Any request, for example "run the unit tests" | Typed into the Copilot pane and sent. The reply is read aloud. |
| Anything while it reads | Reading stops at once, and GPT-Live listens. |
| "continue" or "go on" | Reading resumes where you interrupted it. |
| "stop", "cancel", or "never mind" | The voice stops talking. Copilot keeps working; say "continue" to hear the rest. |
| "shush" or "stop listening" | The conversation ends, even while Copilot is working. Copilot's work isn't cancelled. |
| "slower", "shorter", "repeat that" | GPT-Live adjusts how it speaks. |

Every reply is read in full. Code blocks, diffs, shell commands, URLs and Markdown syntax are
skipped; they stay on screen. talk-pilot checks GPT-Live's transcript of what it said and asks it
again for any sentence it left out. Set `readout.mode` to `summary` for short summaries instead.

## Commands

| Command | What it does |
| --- | --- |
| `/talk` | Starts listening. |
| `/talk-voice` | Opens a voice picker below Copilot in Rex, cmux or herdr. Each voice speaks as you move to it; Enter keeps it. In other terminals, Copilot's own list opens and you hear the voice after picking it. |
| `/talk-voice meridian` | Sets a voice by name and plays its sample. `/talk voice …` works too. |
| `/shush` | Stops listening. The CLI holds slash commands while Copilot is working, so say "shush" then. |

No talk-pilot command, and nothing you say, cancels Copilot's work. To cancel a turn, press Esc
in the CLI.

<p align="center"><img src="assets/screenshots/voice-picker.jpg" alt="The /talk-voice picker in a terminal: a list of voices with marin, the default, selected and playing. Arrow keys listen, Enter chooses, Esc cancels." width="448"></p>

## Menu bar

While `/talk` is on, a talk-pilot icon sits in the macOS menu bar. Its traces move while
GPT-Live speaks, and a slash crosses it while the microphone is muted.

<p align="center"><img src="assets/screenshots/menu-bar.jpg" alt="The talk-pilot menu open from its menu bar icon while GPT-Live speaks: Mute microphone, Stop speaking, Continue reading (dimmed, nothing to continue), Change voice (marin)…, End conversation" width="600"></p>

| Menu item | What it does |
| --- | --- |
| Mute microphone | GPT-Live hears silence until you unmute. Talking no longer interrupts the read-out. |
| Stop speaking | The voice stops now. Copilot keeps working, and the rest of the reply waits. |
| Continue reading | Reads the rest of the reply from where it stopped. |
| Change voice… | Opens the voice picker, like `/talk-voice`. |
| End conversation | Same as `/shush`, and works while Copilot is busy. |

Set `menuBar` to `false` in the config to hide the icon.

## Requirements

- macOS on Apple silicon, with Xcode or the Command Line Tools (`xcrun swiftc`). The audio
  helper is built from source on first use.
- GitHub Copilot CLI with extensions on: run `/settings experimental on` once.
- An Azure subscription and `az login`. API keys are not used.
- Any macOS terminal. In [Rex](https://www.superlogical.com/rex/docs/what-is-rex),
  [cmux](https://cmux.com) and [herdr](https://herdr.dev), your words are typed into the Copilot
  pane, so you can also answer Copilot's questions by voice, and `/talk-voice` opens below
  Copilot. In other terminals, such as Terminal, iTerm2 or Ghostty, your words are sent to the
  session directly. There, while Copilot waits on a question, they queue as your next message,
  and you answer the question with the keyboard.

## Set up

1. Create the Azure resources: a Foundry resource with a `talk-pilot` project, a `gpt-live-1.2`
   deployment, and the Foundry User role for your account.

   ```sh
   scripts/deploy-azure.sh what-if   # preview
   scripts/deploy-azure.sh           # deploy and write ~/.config/talk-pilot/config.json
   ```

2. Install the plugin from its marketplace (this repo):

   ```sh
   copilot plugin marketplace add macromania/talk-pilot
   copilot plugin install talk-pilot@talk-pilot
   ```

   Update later with `copilot plugin update talk-pilot`.

3. In a Copilot CLI session, run `/talk`. The first run builds the audio helper, which takes a
   few seconds. macOS asks once to let your terminal app use the microphone. The talk-pilot icon
   appears in the menu bar while it listens.

Laptop speakers work: the audio helper cancels the echo of GPT-Live's voice, so it doesn't hear
itself. Headphones work too.

## Configure

Settings live in `~/.config/talk-pilot/config.json`. The deploy script writes `endpoint` and
`deployment`; everything else is optional. See [docs/configuration.md](docs/configuration.md).

```json
{
  "endpoint": "https://ais-talk-pilot-xxxx.openai.azure.com/",
  "deployment": "gpt-live-1.2",
  "readout": { "mode": "verbatim" }
}
```

`readout.mode` is `verbatim` (default, word for word without code), `summary` (one or two
sentences per reply), or `off` (only says that a reply arrived, and reads questions).

## Security and privacy

- **Anyone the microphone hears can give Copilot instructions.** That includes other people
  and audio from other apps: echo cancellation removes only talk-pilot's own voice. In Rex,
  cmux and herdr, requests are typed into whatever the Copilot pane shows, including an open
  question or approval prompt. With `--allow-all` or `--yolo`, Copilot carries them out without asking. Say "shush"
  or mute the microphone from the menu bar when you step away.
- **What goes to Azure:** your microphone audio while `/talk` is on, and Copilot's replies
  without code blocks, diffs, commands and URLs, so GPT-Live can read them. Replies can still
  quote your files in prose. Sessions aren't stored.
- **Sign-in:** talk-pilot uses a token from your `az login` for each session and stores
  nothing. The Bicep turns API keys off on the Foundry resource.
- **Debug log:** off by default. With `debug` on, `~/Library/Logs/talk-pilot/debug.log` records
  what you said and what was read aloud.

## Cost

GPT-Live on Azure bills per minute of an open session: about $0.05 a minute while talking and
$0.02 a minute idle. Copilot's own work uses your Copilot plan as usual. A muted microphone
keeps the session open, so it still bills. When you are done, say "shush" or choose End
conversation in the menu bar.

## Develop

```sh
npm test                 # unit tests
npm run build:native     # compile the audio helper to native/.build/
npm run lint:bicep       # lint and build the Bicep
npm run smoke:live       # real GPT-Live session with synthetic speech
npm run render:brand     # re-render the social card and banner from assets/brand/src/
```

[docs/architecture.md](docs/architecture.md) explains how the pieces fit and why.

## License

MIT
