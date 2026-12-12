# SoundCloud TV — UI mockups

Static design prototype for the phone → TV controller. No build step, no server, no sockets.

## Open it

- `index.html` — both screens side by side (start here)
- `tv.html` — TV screen, standalone. Starts on the unlock gate.
- `tv.html?unlocked=1` — same screen, gate already dismissed (the hub embeds this)
- `phone.html` — phone remote

## What is interactive

**TV**
- Unlock gate → now playing state (overlay + toast)
- Play/pause, prev/next, volume, mute
- `L` or the Diagnostics button opens the widget log
- "No-gesture load" and "Simulate error" demo the two Phase 1 gate scenarios
- Progress ticks; the queue advances on track end

**Phone**
- Search filters the mock catalog; Enter play
- Pasting a `soundcloud.com` URL turns it into a single "link" queue item
- Tapping a result sends it to the TV (toast confirms)
- Tap the status pill to simulate the TV dropping offline — the footer disables
- The last row is a permanently unavailable track, to preview the error toast

## Files

```
mockups/
  index.html          hub / presentation page
  tv.html             TV screen
  phone.html          phone remote
  styles/base.css     tokens, bevels, buttons, bars, ranges
  styles/tv.css       TV layout (scales with viewport width)
  styles/phone.css    phone layout (max 430px column)
  styles/hub.css      hub layout and device frames
  tv.js               TV state machine, fake widget log
  phone.js            catalog, search, queue, TV-online state
  hub.js              reveal animation, 1/2 keyboard shortcuts
```

## Design tokens

All in `styles/base.css` under `:root`. Strictly monochrome: hierarchy comes
from luminance only, no hue anywhere. Depth is a hairline border plus a 1px
inset highlight on top and a 1px inset shade at the bottom — no soft drop
shadows, no glows.

- Background `#08080A`, surface `#151517`, text `#F5F5F5`, muted `#93939A`
- Radii: 10 / 14 / 20 / 26 / pill
- Type: Inter for UI, JetBrains Mono for diagnostics

These are mockups. Production TV code must stay ES5-safe for the Tizen
browser; this prototype uses modern JS on purpose.
