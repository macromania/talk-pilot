# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Developers who use GitHub Copilot CLI in a terminal on a Mac and want to talk to it instead of
typing: ask for work out loud, hear the reply, interrupt it, and keep going hands-free. The
author is the first user; the project is public and open source for anyone with an Azure
subscription.

## Product Purpose

talk-pilot is a Copilot CLI plugin that turns a Copilot session into a spoken conversation.
`/talk` starts listening; what the user says is typed into the Copilot pane, and Copilot's
streamed reply is read aloud. Success is a full working session with Copilot without touching
the keyboard: requests go in by voice, every reply comes back as speech, and the user can cut in
at any moment.

## Positioning

A full-duplex GPT-Live voice on the user's own Azure resource that types into the real Copilot
pane and reads Copilot's own words back, skipping code. It is a voice for an existing agent, not
a new agent, and it listens while it speaks.

## Operating Context

- Runs inside GitHub Copilot CLI sessions in any macOS terminal, with laptop speakers or
  headphones. In Rex, cmux and herdr it types into the Copilot pane; in others it sends to the
  session directly.
- Signs in with the user's `az login`; deploys a Foundry resource, project and `gpt-live-1.2`
  deployment with Bicep.
- Commands: `/talk`, `/talk-voice`, `/shush`; spoken "stop", "continue", "shush"; a macOS menu
  bar menu with Mute microphone, Stop speaking, Continue reading, Change voice and End
  conversation.
- Shared on GitHub (README, social preview card) and in social posts linking to the repo.

## Capabilities and Constraints

- macOS only (echo-cancelling Swift audio helper built on first use).
- Reads replies word for word by default, without code blocks, diffs, commands or URLs; summary
  mode is a setting.
- 38 GPT-Live voices available on Azure; the voice is picked with `/talk-voice`.
- Billing is per minute of an open GPT-Live session on the user's Azure subscription.

## Brand Commitments

- The name is `talk-pilot`, written in lowercase.
- Independent open-source project, not affiliated with GitHub, Microsoft or OpenAI. Its identity
  must not use or imitate the GitHub, Copilot, Microsoft or OpenAI marks.
- MIT licensed; repository `macromania/talk-pilot`.

## Evidence on Hand

- Working plugin, tests, CI, and live checks against Azure in the repository.
- Real screenshots in `assets/screenshots/`: a spoken request answered in Copilot CLI, the
  `/talk-voice` picker, and the menu bar menu.
- No users, testimonials, press or benchmarks yet; do not invent any.

## Product Principles

- Voice first: everything a user does by voice must work without looking at the screen.
- Copilot's words, not a paraphrase: read the agent's reply faithfully; summaries are opt-in.
- Interruptible: the user can always talk over it, stop it, or end it, and none of these cancels
  Copilot's work.
- Own your stack: runs on the user's Azure with their own sign-in, no shared keys.
