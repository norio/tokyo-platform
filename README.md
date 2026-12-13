# Kōenji Station

> A fork of [norio/tokyo-platform](https://github.com/norio/tokyo-platform) with WebXR support for headsets, see [WebXR](#webxr).

Walk through Tokyo’s Kōenji Station at sunset in 2026 or in the summer of 2126.

[Play the demo](https://norio.github.io/tokyo-platform/) · [Start in 2126](https://norio.github.io/tokyo-platform/?year=2126)

Click to start. Use **WASD** to move, the **mouse** to look around, and **T** to switch years.

In 2126, press **F** to switch all water reflections between SSR and planar.

Run locally with Node.js 24 and a desktop browser with WebGL 2.

```sh
npm ci
npm run dev
```

## WebXR

This fork adds a WebXR mode, made for Apple Vision Pro and also usable with
controller headsets. On a browser with immersive WebXR an **Enter VR** bar
appears at the top of the page. Each eye goes through the station's full
rendering pipeline (shadows, light shafts, bloom, water reflections), at a
resolution that adapts to hold the frame rate you pick.

| | |
|---|---|
| **Teleport** | Right hand, back of the hand towards you: point at the floor, a ring shows where you'll land; pinch to jump |
| **Switch years** | Left hand, back of the hand towards you: pinch |
| **Walk** | Walk around your room, the platform sits on your real floor |
| **Controllers / gamepads** | Left stick walks, right stick snap-turns, trigger teleports where the right controller points, A/X switches years |

Pinches only count with the back of your hand towards you, because with the
palm up visionOS shows its own controls. Asking for hand tracking makes
visionOS hide your real hands, so the page draws stand-in hands instead.
Choose **Look + pinch** in the Move menu to keep your real hands: look at the
floor and hold a right-hand pinch to see the ring, then release to jump. A
left-hand pinch switches years.

To try it on a headset from your computer (WebXR needs HTTPS):

```sh
npm run xr
```

This serves the site on port 5443 with a local certificate authority it
creates in `certs/`, and prints the headset's diagnostics in the terminal.
Install `certs/ca.pem` on the headset once. On Vision Pro, open
`https://<your-mac>.local:5443/__xr/ca.pem` in Safari, install the profile in
Settings > General > VPN & Device Management, and turn it on in Settings >
General > About > Certificate Trust Settings. To reuse a CA the headset already
trusts, run `XR_CERTS=/path/to/certs npm run xr`.

URL options: `?xrhands=0` (look + pinch), `?xrfps=0|30|45|60|90` (target frame
rate, 0 fixes the size), `?xrpx=1.2` (maximum megapixels per eye),
`?xrheight=standing` (the walker's 1.56 m eye height instead of your own).

`npm run xr:smoke` checks WebXR mode in desktop Chrome with a scripted fake
headset, and writes both eyes to `previews/`.

[MIT License](LICENSE) · [CC0 asset credits](CREDITS.md)
