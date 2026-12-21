# Configuration

talk-pilot reads `~/.config/talk-pilot/config.json`. Set `TALK_PILOT_CONFIG` to use another
file, or `XDG_CONFIG_HOME` to move the folder. Values you leave out use the defaults below.
`/talk` checks the file and reports problems in the Copilot timeline or Pi notifications.
Both hosts share this configuration.

| Setting | Default | Meaning |
| --- | --- | --- |
| `endpoint` | none (required) | Foundry resource endpoint, such as `https://ais-talk-pilot-xxxx.openai.azure.com/`. `scripts/deploy-azure.sh` writes it. |
| `deployment` | `gpt-live-1.2` | Name of the GPT-Live deployment. |
| `voice` | `marin` | GPT-Live voice. `/talk-voice` lists the 38 voices Azure accepted in testing and saves your pick here. |
| `speechEagerness` | `medium` | How readily GPT-Live replies during a pause: `low`, `medium`, or `high`. |
| `greeting` | `Listening.` | What GPT-Live says when the session starts. Set `""` for silence. |
| `readout.mode` | `verbatim` | `verbatim`: the agent's prose word for word, without code, diffs, commands, or URLs. `summary`: one or two sentences per reply. `off`: says that a reply arrived and reads questions only. |
| `readout.maxChunkChars` | `1200` | Largest piece of text sent to GPT-Live at once. GPT-Live accepts up to 500 tokens. |
| `input.method` | `auto` | How requests reach the agent. For Copilot, `auto` types into the Copilot pane when Copilot runs in Rex, cmux or herdr, judged by `TERM_PROGRAM`, and otherwise sends them to the session directly. For Pi, `auto` always sends them directly, queued as follow-ups while Pi is busy; `/talk-voice` still opens its picker in the pane. `rex`, `cmux` or `herdr` type into that terminal's pane for either agent, even when `TERM_PROGRAM` says otherwise, for example under tmux. `sdk` always sends directly. |
| `audio.backend` | `auto` | `native` uses the Swift helper with echo cancellation. `ffmpeg` uses `ffmpeg` and `ffplay` without echo cancellation, so use headphones with it. `auto` tries `native` first. |
| `audio.echoCancellation` | `true` | Turns the helper's echo cancellation on or off. |
| `audio.bargeInDb` | `-38` | Microphone level, in dBFS, that counts as you starting to talk. Raise it, for example to `-32`, if background noise interrupts the read-out. |
| `audio.inputDevice` | `:0` | Microphone for the `ffmpeg` backend, in `ffmpeg -f avfoundation` syntax. The native helper uses the system default. |
| `menuBar` | `true` | Shows the talk-pilot menu bar item during a conversation, with mute, stop speaking, continue, voice, and end. Needs the `native` audio backend. |
| `azCommand` | `az` | Azure CLI command used to get a token. |
| `rexCommand` | `rex` | Rex CLI command used to type into the pane and open the voice picker. |
| `cmuxCommand` | `cmux` | cmux CLI command. When `cmux` isn't on PATH, the CLI inside `/Applications/cmux.app` is used. |
| `herdrCommand` | `herdr` | herdr CLI command. |
| `debug` | `false` | Writes transcripts, hand-offs, read-out pieces and GPT-Live events to the debug log. The log contains what you said; turn it off when you're done. |
| `debugLog` | `~/Library/Logs/talk-pilot/debug.log` | Where `debug` writes. |

## Azure resources

`scripts/deploy-azure.sh` deploys `infra/main.bicep`. These environment variables change its
target:

| Variable | Default |
| --- | --- |
| `TALK_PILOT_LOCATION` | `swedencentral` |
| `TALK_PILOT_RESOURCE_GROUP` | `rg-talk-pilot` |

Capacity and SKU are in `infra/main.bicepparam`.
