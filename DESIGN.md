---
name: talk-pilot
description: "Stop reading the stream. Start talking."
colors:
  ch1: "#5BFF3A"
  ch2: "#2E9E3A"
  ch2-text: "#7FD68A"
  trigger: "#FFB000"
  bezel: "#1C1F24"
  screen: "#101317"
  edge: "#2A2E35"
  rule: "#3A3F47"
  graticule: "#8A8F98"
  text: "#D7DBE0"
typography:
  display:
    fontFamily: "Saira Semi Condensed, sans-serif"
    fontSize: "136px"
    fontWeight: 800
    lineHeight: 0.9
    letterSpacing: "-0.02em"
  display-header:
    fontFamily: "Saira Semi Condensed, sans-serif"
    fontSize: "150px"
    fontWeight: 800
    lineHeight: 0.9
    letterSpacing: "-0.02em"
  headline:
    fontFamily: "Saira Semi Condensed, sans-serif"
    fontSize: "40px"
    fontWeight: 500
    lineHeight: 1.22
  headline-header:
    fontFamily: "Saira Semi Condensed, sans-serif"
    fontSize: "46px"
    fontWeight: 500
    lineHeight: 1.15
  title:
    fontFamily: "Saira Semi Condensed, sans-serif"
    fontSize: "36px"
    fontWeight: 600
    letterSpacing: "0.01em"
  label:
    fontFamily: "Saira Semi Condensed, sans-serif"
    fontSize: "24px"
    fontWeight: 600
    letterSpacing: "0.08em"
    fontFeature: '"tnum"'
  label-axis:
    fontFamily: "Saira Semi Condensed, sans-serif"
    fontSize: "15px"
    fontWeight: 500
    fontFeature: '"tnum"'
rounded:
  key: "8px"
  screen: "18px"
  face-header: "20px"
  face: "22px"
  banner: "28px"
spacing:
  card-margin: "72px"
  face-inset: "18px"
  face-inset-header: "12px"
  key-gap: "14px"
  header-mark-inset: "56px"
  header-mark-gap: "40px"
components:
  mark:
    backgroundColor: "{colors.bezel}"
    size: "64px"
  wordmark:
    textColor: "{colors.ch1}"
    typography: "{typography.display}"
  wordmark-header:
    textColor: "{colors.ch1}"
    typography: "{typography.display-header}"
  tagline:
    textColor: "{colors.text}"
    typography: "{typography.headline}"
  tagline-header:
    textColor: "{colors.text}"
    typography: "{typography.headline-header}"
  key:
    backgroundColor: "{colors.edge}"
    textColor: "{colors.text}"
    typography: "{typography.label}"
    rounded: "{rounded.key}"
    padding: "6px 18px 7px"
  readout-ch1:
    textColor: "{colors.ch1}"
    typography: "{typography.label}"
  readout-ch2:
    textColor: "{colors.ch2-text}"
    typography: "{typography.label}"
  scope-screen:
    backgroundColor: "{colors.screen}"
    rounded: "{rounded.screen}"
    width: "512px"
    height: "404px"
  axis-label:
    textColor: "{colors.graticule}"
    typography: "{typography.label-axis}"
  caption:
    textColor: "{colors.text}"
    typography: "{typography.title}"
  caption-rule:
    backgroundColor: "{colors.rule}"
    height: "2px"
  social-card:
    backgroundColor: "{colors.bezel}"
    width: "1280px"
    height: "640px"
  readme-header:
    backgroundColor: "{colors.bezel}"
    rounded: "{rounded.banner}"
    width: "1280px"
    height: "320px"
---

# Design System: talk-pilot

## Overview

**Creative North Star: "The Signal Bench"**

talk-pilot looks like one oscilloscope on a bench: a dark instrument housing, a recessed screen with an etched graticule, and two traces locked on the same timebase. CH1, the bright phosphor trace, is you. CH2, the deeper green trace, is Copilot. Both run at once and cross on the center line, which is the product's claim drawn as a picture: it listens while it speaks. An amber trigger marker says the two are locked.

The system is a small brand kit, not an app: one mark, one README header and one social preview card, each built as HTML or SVG and rendered to PNG. The card's front panel carries the same controls as the product's menu bar menu, so the picture and the product agree. Everything is dark, flat and outlined with 2 px strokes. The lowercase wordmark in phosphor green is the loudest element on every surface, the mark or the scope screen carries the picture, and all text is one semi-condensed typeface in three weights. Every size is chosen for the smallest place the asset is shown: a 16 px browser tab, a 40 px avatar, a phone feed about 340 px wide.

The world rejects the voice-tool default of a speech bubble or a lone sound wave on a gradient tile, and it carries no GitHub, Copilot, Microsoft or OpenAI mark.

**Key Characteristics:**
- Two channels on one screen: CH1 (you) and CH2 (Copilot) are always drawn together, locked.
- A dark instrument housing; depth comes from a recessed screen, not from shadows.
- One typeface, Saira Semi Condensed, self-hosted in weights 500, 600 and 800.
- Amber appears only as the trigger markers.
- Sized for the smallest display: 16 px tab icon, 40 px avatar, about 340 px of phone width.

## Colors

A near-black instrument palette with two greens for the two voices and one amber for the trigger.

### Primary
- **CH1 Phosphor** (#5BFF3A): the user's channel. The wordmark, the CH1 trace and the CH1 readout. It is the brand color: when a surface has one colored element, it is this one.

### Secondary
- **CH2 Deep Phosphor** (#2E9E3A): Copilot's channel. The CH2 trace. Use it for strokes, not for small text.
- **CH2 Readout** (#7FD68A): Copilot's channel lifted for text, used for the CH2 readout on the scope screen (10.5:1 on Screen). CH2 Deep Phosphor measured 4.77:1 on the bezel and blurred at 24 px in a phone feed.

### Tertiary
- **Trigger Amber** (#FFB000): the trigger markers on the scope screen and the mark.

### Neutral
- **Bezel** (#1C1F24): the instrument housing. Background of the card, the README header banner and the outer tile of the mark.
- **Screen** (#101317): the recessed scope screen, darker than the bezel. Only traces, the graticule and axis numbers sit on it.
- **Edge** (#2A2E35): the 2 px outline of the inset face and of the screen, and the fill of the front-panel keys.
- **Rule** (#3A3F47): the 2 px rule above the card's caption, and the 2 px border of the front-panel keys.
- **Graticule** (#8A8F98): grid lines at low opacity (0.26 for card divisions, 0.3 in the mark), center axes and ticks at 0.55 to 0.6, and axis numbers at full strength.
- **Readout Text** (#D7DBE0): the tagline and the URL caption, 11.88:1 on the bezel, and the key labels, 9.8:1 on Edge.

### Named Rules
**The Amber Lock Rule.** Trigger Amber marks the trigger and nothing else: not links, not highlights, not warnings, not keys.

**The Readable Green Rule.** Text in Copilot's channel is set in CH2 Readout (#7FD68A), never in CH2 Deep Phosphor (#2E9E3A), which stays a trace and border color.

## Typography

**Display Font:** Saira Semi Condensed 800 (with sans-serif)
**Body Font:** Saira Semi Condensed 500 (with sans-serif)
**Label Font:** Saira Semi Condensed 600 (with sans-serif)

**Character:** One semi-condensed instrument face in three weights. Weight 800 gives a dense, tight lowercase wordmark; 500 reads as calm panel text; 600 in spaced capitals reads as front-panel labels. Tabular numerals are on for all text (`font-variant-numeric: tabular-nums` on the body in `assets/brand/src/brand.css`).

The fonts are self-hosted as WOFF2 in `assets/brand/fonts/` under the SIL Open Font License (`assets/brand/fonts/OFL.txt`). `assets/brand/src/brand.css` loads the latin subset of each weight with `font-display: block`, so a render waits for the face instead of capturing a fallback.

### Hierarchy
- **Display** (800, 136 px on the card and 150 px in the README header, line-height 0.9, letter-spacing -0.02em): the wordmark "talk-pilot" in CH1 Phosphor. Only the name is set this way.
- **Headline** (500; 40 px on two lines at line-height 1.22 on the card, 46 px on one line at line-height 1.15 in the README header): the tagline in Readout Text.
- **Title** (600, 36 px, letter-spacing 0.01em): the repository URL under the card's rule.
- **Label** (600, 24 px, letter-spacing 0.08em, uppercase): the front-panel keys and the channel readout. The source text is sentence case ("Mute", "CH1 you"); CSS sets the capitals.
- **Axis label** (500, 15 px): the + and − ends of the vertical axis, in Graticule. Scale texture; it may blur at phone width.

### Named Rules
**The Lowercase Name Rule.** The name is always "talk-pilot": lowercase and hyphenated, including at the start of a sentence.

**The Smallest Screen Rule.** Size text for the smallest place it is shown. In a 340 px phone feed the card scales to about 27%, so information on the card is never smaller than the 24 px keys and readout (about 6 px on the phone) and the URL caption is 36 px. The README header scales about the same in a 342 px phone column, so its tagline is 46 px and it has no keys or readout.

## Layout

Each surface is a fixed-size canvas, laid out in absolute pixels and rendered to one PNG that the host scales. There is no responsive CSS; legibility at small sizes comes from the type sizes above.

- **Social preview card** (1280 × 640, rendered at 1x). The bezel fills the canvas. The inset face sits 18 px in. The left column holds the wordmark at x 72, then the two-line tagline and the four front-panel keys at x 76, a 4 px optical indent against the wordmark's side bearing. The scope screen (512 × 404) sits on the right at x 700, y 58. A rule runs across the 72 px margins at y 538, and the URL caption sits below it. The URL is the card's call to action.
- **README header** (1280 × 320 CSS px, rendered at 2x to 2560 × 640). A bezel banner with 28 px corners and transparent pixels outside them; the face sits 12 px in. The mark (208 px) sits 56 px from the top and left, the wordmark starts 40 px after it, and the tagline runs on one line under the wordmark. The README no longer shows it; it is kept for places that need a wide banner.
- **README** opens with the social preview card at full width, as `<h1 align="center"><img src="assets/brand/social-preview.png" ... width="100%"></h1>`, so the first thing a reader sees is the same picture a link preview shows.
- **Mark** (64 × 64 grid). A 2-unit margin, a bezel tile 60 units wide, and a screen inset 5 units from the tile. The graticule is 4 × 4 with stronger center axes; the traces run from x 10 to x 55.

## Elevation & Depth

The system is flat: no shadows, glows, gradients or blur. Depth is one step of recess. The Screen is darker than the Bezel and is outlined by a 2 px Edge stroke, and the inset face is a 2 px Edge outline drawn inside the Bezel. Traces are crisp round-capped strokes with no bloom, so the two channels stay distinct at 16 px.

### Named Rules
**The Recessed Screen Rule.** Depth comes from setting a darker panel inside a lighter one with a 2 px edge stroke. Nothing is lifted with a shadow.

## Shapes

Rounded rectangles nested inside each other, 2 px outlines, round-capped traces, and a small solid triangle for the trigger.

- **Corners:** keys 8 px, the scope screen 18 px, the inset face 22 px on the card and 20 px in the README header, the README header banner 28 px. In the mark, the tile corner is 14 units and the screen corner 9 units on its 64-unit grid. The card itself is a full-bleed rectangle; its rounded instrument is drawn by the face outline.
- **Strokes:** 2 px for the face, the screen, key borders and the caption rule. Traces are thicker, with round caps: CH1 3.6, CH2 3.0 on the card and 3.2 in the mark.
- **Trigger marker:** a solid Trigger Amber triangle pointing at the trigger point. The card has one on the top edge at division 5 and one on the left edge at the center line; the mark has one on the left edge at the center line.

### Named Rules
**The Two-Pixel Rule.** Every outline (face, screen, key and caption rule) is a 2 px solid stroke.

## Components

### Sources and rendering
- `assets/brand/src/brand.css`: the color tokens as CSS custom properties (`--ch1`, `--bezel` and the rest), the `@font-face` rules, and the wordmark, key and readout styles. Both HTML sources link it.
- `assets/brand/src/social-preview.html` renders to `assets/brand/social-preview.png`.
- `assets/brand/src/readme-header.html` renders to `assets/brand/readme-header.png`. It embeds `assets/brand/mark.svg`.
- `assets/brand/mark.svg`: the mark, a standalone SVG with literal hex values that match the tokens.
- Run `npm run render:brand` after any change in `assets/brand/src/` or to `assets/brand/mark.svg`. It runs `scripts/render-brand.sh`, which uses headless Chrome (set `CHROME` to use another Chrome or Chromium binary), renders the card at 1x and the header at 2x on a transparent background, and writes the provenance of each PNG into it (a `tEXt` chunk with key `impeccable:prompt` naming the source file and render size).
- **Upload the card by hand after every re-render.** Link previews on X, LinkedIn, Slack and Teams use only the image uploaded at GitHub repo Settings → General → Social preview; they never use the README image. Upload `assets/brand/social-preview.png` there. GitHub has no API for this upload.

### Mark
The one symbol of the project: a scope screen in a bezel tile with both traces and the trigger.
- **File:** `assets/brand/mark.svg` at every size. It replaced an earlier `mark-small.svg`, which was retired because `mark.svg` reads better at 16 px.
- **Sizes it must read at:** 40 px as a GitHub avatar (round crop) and 16 px as a browser tab icon, on white and on GitHub's dark background.
- **Drawing:** Bezel tile, Screen panel, graticule lines in Graticule, the CH2 trace under the CH1 trace (1.5 cycles each, mirror images that cross on the center line), and a Trigger Amber triangle on the left edge.
- **On a bezel:** in the README header the mark's own tile merges with the banner, so only its screen shows. On a dark page such as GitHub dark the tile barely separates from the page (1.15:1), and the mark reads by its screen and traces.

### Wordmark and tagline
- **Wordmark:** "talk-pilot" set as live text (not outlined), Display style in CH1 Phosphor, never wrapping. 136 px on the card, 150 px in the README header.
- **Tagline:** in Readout Text. The README header has one line at 46 px: "Stop reading the stream. Start talking." The card has two lines at 40 px: "Stop reading the stream." / "Start talking to Copilot CLI." The card names Copilot CLI because a link preview has no README around it to say what the tool is for.

### Front-panel keys
The controls the product's menu bar menu offers, drawn as instrument keys.
- **Style:** Edge fill, 2 px Rule border, 8 px corners, padding 6 px 18 px 7 px, Label type in Readout Text, 14 px apart in a row.
- **Keys:** Mute, Stop, Continue, End, in that order. They stand for the menu's Mute microphone, Stop speaking, Continue reading and End conversation. Change voice has no key: a fifth key would run into the scope screen.
- **Where:** only on the card, under the tagline. The README header has none.
- **Retired:** the CH1, CH2 and TRIG chips that stood here before; the channel names moved to the channel readout.

**The Front Panel Rule.** A key names a control the product really has, in the menu's words. It is never a feature tag, a badge or a label above a heading.

### Channel readout
The legend for the two traces, set on the scope screen's bottom row the way a scope shows its channel settings.
- **Style:** Label type, 24 px. "CH1 you" in CH1 Phosphor under the graticule's left edge; "CH2 Copilot" in CH2 Readout, right-aligned under its right edge.
- **Where:** only on the card's scope screen, in the row the axis numbers 0 to 10 used to take.

### Scope screen
The signature component: the picture of two voices locked on one screen.
- **Panel:** 512 × 404, Screen fill, 18 px corners, 2 px Edge outline.
- **Graticule:** 10 divisions wide and 8 high, 40 px each. Division lines in Graticule at 0.26 opacity; center axes at 0.6 with a tick every fifth of a division.
- **Axes:** + and − at the ends of the vertical axis, in Axis label type. The channel readout takes the row under the plot.
- **Traces:** two sine waves with the same period (two cycles across ten divisions). CH2 is the mirror of CH1; both start and end on the center line and cross it together every half cycle. CH2 is drawn first at 3 px, CH1 on top at 3.6 px.
- **Trigger:** Trigger Amber triangles on the top edge at division 5 and on the left edge at the center line.

**The Two Channels Rule.** Wherever a trace is drawn, both are drawn: CH2 underneath, CH1 on top and heavier. A single trace is the lone sound wave this world rejects.

### Ruled caption
The card's foot: a 2 px Rule line across the 72 px margins, then `github.com/macromania/talk-pilot` in Title type and Readout Text.

### README header
A bezel banner with the mark, the wordmark and the one-line tagline. No keys, readout or URL. Not shown in the README, which opens with the social preview card; kept for places that need a wide banner. On GitHub's light theme it reads as a dark panel (16.5:1 against white); on the dark theme the Edge outline of the inset face marks its border.

### Social preview card
The 1280 × 640 card uploaded as the GitHub social preview and shown at the top of the README: the wordmark, the two-line tagline and the front-panel keys on the left, the scope screen with its channel readout on the right, and the ruled caption at the foot.

### Screenshots
Real captures of the product in `assets/screenshots/`, saved as JPEG at quality 90 to keep the README light. Each shows a terminal window or the menu over the stock macOS Sonoma wallpaper, under a menu bar that holds only the talk-pilot icon and the system's battery, Wi-Fi, Control Center and clock, so no personal menu bar items appear. Account names and plan usage are painted over in the window's own background colour, not blurred.

## Do's and Don'ts

### Do:
- **Do** take colors from the custom properties in `assets/brand/src/brand.css`; in a standalone SVG, use the same hex values literally.
- **Do** write the name as lowercase "talk-pilot" everywhere, including at the start of a sentence.
- **Do** draw both traces whenever you draw one: CH1 (#5BFF3A) for the user on top, CH2 (#2E9E3A) for Copilot underneath.
- **Do** set any text in Copilot's channel in CH2 Readout (#7FD68A).
- **Do** check every new or changed asset where it is shown: the mark at 40 px and 16 px, the README header on GitHub's light and dark themes and in a 342 px phone column, the card at 340 px wide.
- **Do** run `npm run render:brand` after editing `assets/brand/src/` or `assets/brand/mark.svg`, commit both PNGs, then upload `assets/brand/social-preview.png` at GitHub repo Settings → General → Social preview.
- **Do** use `assets/brand/mark.svg` at every size.

### Don't:
- **Don't** use Trigger Amber (#FFB000) for anything except the trigger markers.
- **Don't** use or imitate the GitHub, Copilot, Microsoft or OpenAI marks. The product names may appear as words, as in the tagline.
- **Don't** put information on the card in text smaller than 24 px, and don't add keys or other small text to the README header.
- **Don't** add a key for a control the product doesn't have.
- **Don't** replace the two traces with a speech bubble or a single sound wave on a gradient tile.
- **Don't** add drop shadows, glows or gradient fills; depth is the recessed screen and its 2 px edge.
- **Don't** set Copilot's channel text in CH2 Deep Phosphor (#2E9E3A).
- **Don't** make a separate small-size mark; `mark-small.svg` was retired.
