# Mac app icons

The approved drawings: `<app>.svg` on a grid of 32 cells, and `<app>-16.svg`, a simpler one on 16 cells for icons of 16 and 32 pixels.

`node scripts/generate-app-icons.mjs` writes every PNG of the app's `AppIcon.appiconset` from them. Do not edit those files by hand: `npm run check` compares them with the drawings. To add an app, put its two drawings here and its icon set in `apps` in the script.

- Each file is a dark tile of 824 in 1024 with rounded corners and a see-through margin, because macOS 14 and 15 show an icon file as it is. macOS 27 recognises that shape and draws the tile in its own, without a grey plate behind it.
- Blocks are set to whole pixels at each size, so none is blurred. At 16 pixels the tile is 14 pixels wide, so that the drawing keeps every block.
- There is no Icon Composer (`.icon`) file. Xcode uses one instead of the asset catalog and makes the pictures for older macOS versions itself ([Apple](https://developer.apple.com/documentation/xcode/creating-your-app-icon-using-icon-composer)), and those are blurred at 16 and 32 pixels.
