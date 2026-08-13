# SUPERZOO 2026 EventMap Userscript

Tampermonkey / Violentmonkey userscript for [SUPERZOO 2026 Event Map](https://s23.a2zinc.net/clients/WPA/SZ2026/Public/EventMap.aspx?shMode=E):

- Bulk sync **My Exhibitors** via Tracker API (do not rely on editing the `ExpoPlan` cookie alone)
- Floating **search box** for booth number / company name
- **A\* aisle pathfinding** between two selected booths on the Leaflet map

## Install (one click)

1. Install [Tampermonkey](https://www.tampermonkey.net/) (or Violentmonkey)
2. Open this raw script URL and confirm install:

**https://raw.githubusercontent.com/Mark-Fridge-Channels/sz2026-eventmap-userscript/main/sz2026-annotate-map.user.js**

Or in Tampermonkey: Dashboard → Utilities → **Install from URL** → paste the same link.

3. Open the Event Map page; the panel appears at the top-left.

## Usage

1. Search a booth → select → **start (起)**
2. Search another booth → select → path is drawn to **end (终)**
3. Search a third booth → continues from the previous end

Console helpers:

```js
SZ2026Annotate.run()
SZ2026Route.clear()
SZ2026Route.search('Churu')
```

## License

MIT
