# Volume Control

[Русский](README.md) · **English**

A Firefox extension that controls the volume of each tab independently, from mute to 5×
amplification, with loudness leveling, a Clean Voice equalizer, and per-site settings.
The extension interface is in Russian.

## Features

- **Per-tab volume from 0% to 500%.** Adjust it with the slider, preset buttons (0%, 50%,
  100%, 200%, 300%, and 500%), the mouse wheel (5 percentage points), or the arrow keys
  (1 percentage point).
- **Loudness leveling.** A compressor narrows the gap between quiet and loud passages. The
  peak limiter runs when leveling is enabled and helps reduce distortion above 100% volume.
- **Clean Voice.** An equalizer reduces low-end hum, rumble, and high-end hiss while boosting
  frequencies that make speech clearer. It can help with lectures, podcasts, and streams
  recorded with poor microphones.
- **Per-site settings.** Save volume and audio processing settings for a site to apply them
  automatically on future visits. Changes on that site are saved while the option is enabled.
- **Toolbar badge.** The badge shows the volume percentage, or `≈` when audio processing
  is enabled at 100% volume.
- **Live tab mixer.** The list updates while the popup is open. The speaker button uses
  Firefox's tab mute. The slider stays at 0% while muted and returns to its previous level
  when the tab is unmuted.
- **Player compatibility.** The popup shows when a player only supports volume up to 100%.
  If boosting makes a site go silent, enable **Режим совместимости для сайта** (Compatibility
  mode for this site) in Settings. The current tab reloads with volume control up to 100%
  and effects disabled. Other open tabs on the site pick up the mode when reloaded.

Loudness leveling, Clean Voice, per-site saving, and compatibility mode are in the
**Настройки** (Settings) menu. The header shows which options are enabled while the menu is
collapsed.

### What happens when you navigate

- A manually set volume stays with the tab as you visit other sites while the tab is open.
- Settings loaded for a saved site reset to 100% volume with both effects off when you leave
  for a site without saved settings. They apply again when you return to the saved site.
- The extension treats `www.example.com` and `example.com` as the same site.

## Privacy

Audio is processed locally in Firefox. The extension sends no telemetry. Tab settings are
kept in session storage until the browser closes. Saved site settings and compatibility
mode are kept in the extension's local storage.

## Installation

[Install Volume Control from Mozilla Add-ons](https://addons.mozilla.org/en-US/firefox/addon/volume-control-service/)

Firefox 140 or later is required.

### Temporary installation from source

The extension will stay loaded until Firefox restarts.

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…** and select `manifest.json` from this folder.
3. Open the **Extensions** menu (the puzzle-piece icon), click the gear next to Volume
   Control, and select **Pin to Toolbar**.

After editing the source, click **Reload** for the extension in `about:debugging` and refresh
your open tabs.

## Development

### Project structure

```text
manifest.json         Extension manifest (Manifest V3)
background.js         Manages tab and site settings and updates the toolbar badge
content/page-hook.js  Runs in the page context and reports calls to play()
content/content.js    Applies settings to <audio> and <video> in each page and frame
popup/                Popup with sliders and toggles
icons/icon.svg        Extension icon
```

Firefox loads the source files directly, so there is no build step.

### Validation

```sh
npx web-ext lint
```

### Debugging

- To debug the background script or popup, click **Inspect** for the extension in
  `about:debugging`.
- To debug the content script, open the **Console** in the page's developer tools (F12).
- If the extension has no effect, open its **Permissions** tab in `about:addons` and check
  that access to all sites is enabled.

## How it works

### Storage and messaging

- `storage.session` holds `"tab:<id>": { volume, level, voice, site }` until the browser closes.
- `storage.local` holds `"site:<host>": { volume, level, voice }` across browser restarts.
- `storage.local` holds `"compatibility:<host>": true` separately from saved volume and effects.
- The popup sends `set-state` to the background script. The script saves the new values,
  updates any saved settings for the current site, refreshes the badge, and broadcasts
  `set-state` to all frames in the tab.
- A newly loaded page sends `get-state`. For the top-level frame, the background script also
  applies the site's saved settings or clears settings inherited from a different saved site.
- The background script runs queued updates one at a time through `serial()` so concurrent
  messages do not overwrite each other's changes.

### Audio processing

- **Web Audio.** Media elements feed an audio graph with two output paths.

  ```text
  media elements → input → Clean Voice filters → voiceTrim
    ├─→ plainGain ───────────────────────────→ output
    └─→ compressor → leveledGain → limiter ──→ output
  ```

  - When Clean Voice is off, its filters are set to neutral values. When it is enabled,
    their parameters transition smoothly to the active values.
  - Leveling crossfades between the two output paths. Both effects transition smoothly to
    avoid clicks.
  - This path works with same-origin media, including the `blob:` URLs used by many players.
- **`el.volume` fallback.** When a file is served from another origin without CORS, Web Audio
  outputs silence for security. For such elements, the extension adjusts the element's
  `volume` property directly. This caps volume at 100% and leaves the effects unavailable.
- The extension checks the source again when media metadata loads. Compatibility mode
  uses `el.volume` for all players on the site.
- A tab opened with default settings only connects its media players to Web Audio after
  you change the volume or enable an effect.

The extension finds media elements by listening for `play`, `playing`, and `loadedmetadata`
in the capture phase, scanning with `querySelectorAll` when settings change, and wrapping
`HTMLMediaElement.prototype.play` in `content/page-hook.js` to catch `new Audio()` instances
outside the DOM and media elements in shadow DOM.

### Tuning the audio

The settings are at the top of `content/content.js`.

- `VOICE_FILTERS` defines the Clean Voice equalizer.
  - High-pass cutoff at 90 Hz
  - −3 dB at 300 Hz
  - +5 dB at 3 kHz
  - Low-pass cutoff at 9 kHz

  If voices sound thin, lower the high-pass cutoff to 70 Hz. If they sound harsh, reduce the
  3 kHz boost to +3 dB.

  In Web Audio, `Q` for `highpass` and `lowpass` filters is expressed in decibels. The value
  of −3 dB gives a response without a resonant bump near the cutoff. For `peaking` filters,
  higher `Q` values narrow the affected frequency range.
- `LEVELER` sets the compressor. Web Audio applies makeup gain automatically, so the
  average level can rise. For gentler compression, raise `threshold` to around −24 or lower
  `ratio` to around 3.
- `LIMITER` sets the peak limiter.

## Known limitations

- Clean Voice is an equalizer. Background noise in the same frequency range as speech,
  such as other voices or keyboard sounds, can still be audible.
- The extension processes `<audio>` and `<video>` elements. Audio generated directly by a
  site's Web Audio graph, such as sound from games or synthesizers, is outside its scope.
- If the extension connects a video to its own `AudioContext` first, site features that
  also need to connect that video, such as visualizers, may stop working. A tab opened with
  the default settings avoids this conflict until you change the volume or enable an effect.
- If a same-origin media URL redirects to another origin without CORS, playback may become
  silent after you change the settings. The same can happen if a player already connected
  to Web Audio switches to a cross-origin source without CORS. Enable compatibility mode
  for the site to recover.
- The extension cannot run on protected pages such as `about:*`, `addons.mozilla.org`, or
  Firefox's built-in PDF viewer.
- Web Audio can add a few tens of milliseconds of audio latency.

## License

[MIT](LICENSE)
