---
name: Portable Image Studio
description: Simple and sober. The pictures bring the color.
colors:
  orange: "#ff6a1f"
  orange-hover: "#ff8242"
  on-orange: "#2b0500"
  ink: "#1c1820"
  ink-soft: "#1c1820cc"
  field: "#1c182014"
  sheet: "#fafafa"
  panel: "#ffffff"
  error: "#a3241b"
  dark-ink: "#ffffff"
  dark-ink-soft: "#ffffffc8"
  dark-field: "#ffffff1f"
  dark-sheet: "#0e0d13"
  dark-panel: "#1e1c24"
  dark-raised: "#35313e"
  dark-error: "#ffb09c"
typography:
  screen-title:
    fontFamily: "Figtree, system-ui, sans-serif"
    fontSize: "26px"
    fontWeight: 600
    lineHeight: 1.2
  card-title:
    fontFamily: "Figtree, system-ui, sans-serif"
    fontSize: "22px"
    fontWeight: 600
    lineHeight: 1.25
  body:
    fontFamily: "Figtree, system-ui, sans-serif"
    fontSize: "17px"
    fontWeight: 500
    lineHeight: 1.45
  button:
    fontFamily: "Figtree, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 600
  help:
    fontFamily: "Figtree, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 300
    lineHeight: 1.4
rounded:
  thumb: "18px"
  entry: "24px"
  box: "30px"
  card: "32px"
  pill: "99px"
spacing:
  xs: "8px"
  sm: "16px"
  md: "20px"
  lg: "28px"
  edge: "32px"
components:
  button-main:
    backgroundColor: "{colors.orange}"
    textColor: "{colors.on-orange}"
    rounded: "{rounded.pill}"
    height: "42px"
    padding: "0 24px"
  button-main-hover:
    backgroundColor: "{colors.orange-hover}"
  button-ink:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.sheet}"
    rounded: "{rounded.pill}"
    height: "48px"
    padding: "0 34px"
  button-quiet:
    backgroundColor: "{colors.field}"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    padding: "11px 20px"
  panel:
    backgroundColor: "{colors.panel}"
    rounded: "{rounded.card}"
    padding: "28px"
---

# Design System: Portable Image Studio

The styles are in `app/ui/app.css`. Colors are variables at the top of that file, and the home screen has its own set at `.home`. Change them there, and keep this file in step.

## Overview

**Creative North Star: "Simple and sober"**

The app is a quiet room for pictures. The screens are plain white or near-black, with one font and one orange. Color comes from the pictures: on the home screen, the picture in the middle throws a soft glow behind the cards.

Everything is round and calm. Words are short and plain, because many people arrive from a video and have never used an image model.

**Key Characteristics:**
- Large rounded picture cards, with the middle one bigger
- One orange action on a screen
- Light and dark, both complete
- Few controls, each named for what it does

## Colors

Neutral by default, with one warm accent.

### Primary
- **Orange** (`--act`): the main action (**Make it**, **Change words**), the **Recommended** tag, progress, the text cursor and the keyboard ring. The words on it are dark brown, never white.

### Neutral
- **Ink** (`--ink`): text and the selected choice. In dark it is white.
- **Soft ink** (`--soft`): help lines and facts.
- **Field** (`--field`): quiet buttons, number boxes and thin lines.
- **Sheet** (`--sheet`), **Panel** (`--panel`) and **Raised** (`--raised`): the page, the cards on it, and what floats above them.
- **Error** (`--bad`): problem messages only.

### Named Rules
**The One Orange Rule.** A screen has at most one orange button. A second important button is ink, like **Use this** in Models.

**The Picture Color Rule.** Only the home screen takes color from a picture, and only when a picture is in the middle. The **Make a new picture** card, Library, Models, Settings and the open picture keep the plain colors.

## Typography

**Font:** Figtree, shipped with the app in `app/ui/fonts` so it works offline.

### Hierarchy
- **Screen title** (600, 26px): Library, Models, Settings.
- **Model name** (600, 28px): only the open model card.
- **Card title** (600, 22px; 24px on the home card).
- **Body** (500, 17px; 16px on phones).
- **Button** (600 or 700, 16px).
- **Help** (300, 15px): the small line under a setting. 14px is the smallest text anywhere.
- **Progress** (600, 76px): the percentage while a picture is made. The only giant text, apart from the **Drop to edit this photo** screen.

### Named Rules
**The Light Help Rule.** Help lines use the lightest weight (300), so names stand out without getting bolder.

Numbers that change use equal-width digits, so they do not jump.

## Layout

- Screens have 32px at the sides, 16px on phones. Models and Settings are at most 1120px wide and start at the top.
- **Home:** top bar, a row of cards, the typing box (at most 780px wide).
- **Library:** a grid of cards at least 250px wide with 20px between them, or a list. The search box floats where the typing box is on the home screen.
- **Models:** the list on the left, the tapped model on the right. On phones the model opens under the tapped row.
- **Open picture:** the picture with its words and buttons under it, and the other pictures in a 340px panel on the right. Up to 900px wide, they become one row at the bottom.
- Main widths where the layout changes: 1000, 900, 860, 760, 640, 520 and 480px. Low windows change at 620 and 480px high. At 480px the home cards show only pictures.

## Elevation & Depth

Flat. Cards differ from the page by color and a 1px line (`0 0 0 1px var(--field)`). Only things that float over content have a shadow:
- **Floating bar** (`0 10px 40px #0005`): the Library's search box and selection bar.
- **Message** (`0 6px 24px #0005`): short messages.

## Shapes

- Picture cards and panels 32px, smaller on phones. Typing box 30px. Model rows 24px. Small pictures 18px.
- Buttons and choices are full pills. Icon buttons are circles, 40 to 44px.
- Icons are drawn lines with round ends, about 2px thick.

## Components

- **Main button:** orange pill. Hover is lighter, press shrinks it slightly. While a picture is made it turns to ink and says **Stop**.
- **Ink button:** the main action in Models, and **Next** in the tips.
- **Quiet button:** a pill in the field color. Hover is stronger.
- **Choice:** pills in one track, with the chosen one in ink.
- **Picture card:** the picture fills the card, with its words at the bottom over a dark fade. Cards beside the middle one are 80% of its size and dimmed.
- **Model button:** logo, name and an unload button in one pill at the top right of the home screen. A ring fills around the logo while the model loads. Unloading asks first.
- **Setup page:** one card over the glow of a sample picture. Each step says what will happen, what is happening or what has happened: Install it, Installing…, Installed.
- **Models screen:** it always lists every model, with one open beside the list: the recommended one before the first download, then the downloaded one in use. A second tab lists the LoRA files the same way, and one Add button at the top right adds to the tab that is open.
- **Model card:** choosing, loading and unloading a model all happen on its card, which stays open. The button shows the loading percentage. Only the back button leaves the screen.
- **Back button:** a round arrow at the top left of every screen except home. It returns to the screen before.
- **Tips:** on the first visit, the screen goes dark except for one part, with a small card beside it. **Skip** ends them for good.
- **Keyboard:** every control can be reached with Tab and shows a ring: 3px orange, or an ink line on cards and text boxes.

Motion is short (0.2 to 0.5 seconds) and slows to a stop. Changing pictures in the open picture is instant. When the computer asks for less motion, transitions are off.

## Do's and Don'ts

### Do:
- **Do** show what the computer is doing, how far it is, and the time left when it is known.
- **Do** keep text at a contrast of 4.5 to 1 or more, in light and dark.
- **Do** check a change at 1280, 768 and 375px wide, in both themes, and at 200% zoom.
- **Do** ship fonts, icons and pictures with the app. It must work offline.
- **Do** use the same name everywhere: Library, Settings, Models, Make it, Edit this.

### Don't:
- **Don't** use giant type, big color blocks or decoration. The orange screen while a photo is dragged in is the one exception.
- **Don't** open the picture screen by itself when a picture is finished. It stays in the middle of the home screen.
- **Don't** animate pictures flying or spreading when they change.
- **Don't** put tips or extra panels in Settings.
- **Don't** state a speed or memory number that was not measured.
