# Kōenji Station

Walk through Tokyo’s Kōenji Station at sunset in 2026 or in the summer of 2126.

[Play the demo](https://norio.github.io/tokyo-platform/) · [Start in 2126](https://norio.github.io/tokyo-platform/?year=2126)

Click to start. Use **WASD** to move, the **mouse** to look around, and **T** to switch years.

In 2126, press **F** to switch all water reflections between SSR and planar.

Run locally with Node.js 24 and a desktop browser with WebGL 2.

```sh
npm ci
npm run dev
```

## Phones

Hold the device in landscape. The left thumb steers a stick that appears where it lands, the right thumb drags the view, and the pad on the right repeats the keys: switch years, crouch, mute, restart, fullscreen and controls. Pushing the stick to its rim walks faster.

A phone draws the same picture as a desktop. Both fill the same pixel budget with the same shaders, so a 2400×1080 panel renders every one of its pixels instead of the 1.6× cap a desktop window gets.

**Quality** in the controls panel picks the render tier, and `?quality=low|auto|high|ultra` in the address does the same without the panel.

- **Auto** — the desktop budget. On a phone the resolution steps down only when the frame rate falls below about 45 fps, and climbs back when there is headroom.
- **High** — the desktop budget, pinned.
- **Ultra** — supersampling, more contact shadow, light shaft and water reflection samples, and full-size planar reflections.
- **Saver** — a smaller frame and fewer samples, for heat or battery.

The line under the date shows the render size and frame rate. Tap it to hide it.

[MIT License](LICENSE) · [CC0 asset credits](CREDITS.md)
