# AGENTS.md

talk-pilot is a GitHub Copilot CLI plugin and Pi extension for voice conversations through GPT-Live on Azure.
This file is a map. Details live in `docs/`.

## Where things are

- `plugin.json`: Copilot plugin manifest. `extensions/` holds the Copilot extension and shared code.
- `pi/extension.js`: Pi entry point and session adapter. `package.json` declares it under `pi.extensions`.
- `.github/plugin/marketplace.json`: marketplace `talk-pilot` listing this repo as plugin
  `talk-pilot`. Keep its `version` and `description` in step with `plugin.json`.
- `extensions/talk-pilot/extension.mjs`: registers `/talk` and `/shush`. Command metadata comes
  from `extension.json`; keep both in sync by editing only `extension.json`.
- `extensions/talk-pilot/lib/`: controller and helpers. Start with `controller.mjs`.
- `extensions/talk-pilot/voice-picker.mjs`: the `/talk-voice` picker, run in a split in Rex,
  cmux or herdr. `lib/terminal.mjs` holds the per-terminal commands.
- `extensions/talk-pilot/vendor/ws/`: vendored `ws` 8.x. Plugins install without
  `npm install`, so runtime code has no other dependencies.
- `native/TalkPilotAudio.swift`: echo-cancelling audio helper and menu bar item, built on first
  `/talk`.
- `infra/`: Bicep for the Foundry resource, project, deployment and role.
- `scripts/deploy-azure.sh`: what-if and deploy; writes `~/.config/talk-pilot/config.json`.
- `scripts/smoke-live.mjs`: real GPT-Live session with synthetic speech.
- `assets/brand/`: the mark, README header and social preview card. Edit the HTML in
  `assets/brand/src/`, then run `npm run render:brand`. `DESIGN.md` records the visual system.
- `test/`: unit tests, `node:test`.
- `.github/workflows/ci.yml`: runs the tests and builds the audio helper on macOS, and lints
  the Bicep, on every push and pull request.

## Docs

- `docs/architecture.md`: flow, interruptions, and findings (read before changing audio or
  GPT-Live code).
- `docs/configuration.md`: every setting.

## Commands

```sh
npm test                 # unit tests
npm run build:native     # compile the audio helper
npm run lint:bicep       # bicep lint + build
npm run smoke:live       # needs a deployment and az login
```

## Rules

- Never write to stdout in the extension; it carries JSON-RPC. Use `session.log()` or
  `console.error` (extension log).
- Keep runtime code free of new dependencies.
- GPT-Live appends (`commentary`, `thinking`, `instructions`) take at most 500 tokens.
- Azure rejects unknown session fields; add new ones only when set.
- Test behavior through `TalkController` with the fakes in `test/controller.test.mjs`.
- Every release gets an annotated tag `vX.Y.Z` and a GitHub Release with the same notes. Follow
  Releasing below.

## Releasing

1. Commit `Release X.Y.Z`, setting `version` in `package.json`, `plugin.json` and both places in
   `.github/plugin/marketplace.json`.
2. Tag that commit: `git tag -a vX.Y.Z -F notes.md`. The notes are one summary line, then one
   bullet per user-visible change since the last tag.
3. Push `main` and the tag, and wait for CI to pass.
4. From the repo folder, run
   `gh release create vX.Y.Z --verify-tag --notes-from-tag --title "talk-pilot X.Y.Z"`.
   `--notes-from-tag` doesn't work with `--repo`.
