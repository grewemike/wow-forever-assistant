# Zone map images (optional)

Quest maps in the assistant are drawn on a plain grid by default. To draw the
markers on the real zone map instead, save an image of that zone here.

**File name:** the zone name in lowercase, spaces turned into dashes,
apostrophes and a leading "The" dropped:

| Zone | File |
|---|---|
| Riverglades / The Riverglades | `riverglades.png` |
| Stranglethorn Vale | `stranglethorn-vale.png` |
| Shen'dralas | `shendralas.png` |
| Mount Hyjal | `mount-hyjal.png` |

`.webp`, `.png`, `.jpg` and `.jpeg` all work.

**The image must be the map area only,** with no window border, title bar or
UI around it, so that its edges are coordinates 0 and 100. That's what keeps
the markers lined up. The in-game map is 3:2 (1002 x 668).

These images are Blizzard's artwork. This folder is excluded from git, so they
stay on your computer and are never published with the code.
