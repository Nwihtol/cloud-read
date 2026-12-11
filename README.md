# CloudRead — Google Cloud TTS Extension for Firefox

CloudRead is a Manifest V3 Firefox extension that reads web pages and highlighted text aloud using your own Google Cloud Text-to-Speech API key. It was built as a personal productivity tool for listening to online coursework and technical documentation, with a strict client-side quota guard to keep usage within Google Cloud's monthly free tier.

## Features

- **Bring Your Own Key (Local & Private):** Your Google Cloud API key is stored locally in `browser.storage.local` and sent strictly to `texttospeech.googleapis.com`—no third-party servers or telemetry.
- **Monthly Free-Tier Quota Guard:** Conservatively tracks usage (`max(chars, UTF-8 bytes)`) across Google Cloud's shared SKU billing buckets (Standard/WaveNet, Neural2/Polyglot, Chirp 3 HD, Studio, and Paid-Only), with a configurable safety cutoff (default 95%), Hard Stop protection, 80% desktop warning notifications, manual Console sync, and automatic UTC monthly resets.
- **Smart Content Extraction:** Automatically isolates main article content while filtering out navigation bars, headers, footers, sidebars, and ads—or reads only your highlighted selection.
- **Full Google Cloud Voice Browser:** Search and filter all available Google Cloud voices by language, tier (Chirp 3 HD, Studio, Neural2, WaveNet, Standard), gender, and favorites, with built-in audio previews.
- **Smooth Playback & Controls:** Native MV3 background playback with 2-chunk lookahead prefetching, interactive clickable transcript, live speed and volume controls, right-click context menus, and keyboard shortcuts.

## Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Alt + P` | Play / Pause |
| `Alt + O` | Stop |
| `Alt + ,` | Previous sentence |
| `Alt + .` | Next sentence |

## Installation (Firefox)

> Requires Firefox 121.0 or newer.

1. Download or clone this repository to your computer.
2. Open Firefox and navigate to `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on...**
4. Select the `manifest.json` file in the root of this folder.

## Configuration

1. Click the **CloudRead** icon in your Firefox toolbar and open **Settings** (gear icon).
2. Paste your Google Cloud Text-to-Speech API key (requires the **Cloud Text-to-Speech API** to be enabled in your Google Cloud project).
3. Click **Test Key & Load Voices** to verify your key and populate the voice browser.
4. *(Optional)* Review or adjust your monthly safety cutoff and per-tier limits under **Monthly Free-Tier Character Quota Guard**.

## Project Structure

- `manifest.json` — Firefox Manifest V3 configuration, permissions, and keyboard commands
- `background.js` — Audio playback engine, 2-chunk prefetch queue, context menus, and state sync
- `content.js` — Heuristic main-content and text-selection extractor
- `tts.js` — Google Cloud TTS API client, voice tier categorization, and sentence chunking
- `quota.js` — Serialized monthly quota reservation, refund, and Hard Stop guard
- `popup.html` / `popup.js` / `popup.css` — Toolbar player UI, live transcript, and quota meter
- `options.html` / `options.js` / `options.css` — API key setup, quota management table, and voice browser

## Known Issues

- **Pitch Slider:** The pitch adjustment slider is currently not working as intended and is planned to be fixed in a future update. *(Note: Google Cloud TTS also natively disables pitch adjustments for certain voice tiers such as Chirp 3 HD, Studio, and Journey.)*

## Development Note

Built as a personal utility using AI-assisted development to solve a real-world workflow need (hands-free studying for IT and cybersecurity coursework) while practicing browser extension architecture, API integration, and client-side cost controls.
