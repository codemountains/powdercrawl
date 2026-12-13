---
name: powdercrawl-promo
description: Create short Powdercrawl promos, reels and announcement videos from user-supplied footage with the branded “Find your next powder day.” opener and the original logo and URL animation. Use for Powdercrawl promotional edits and aspect ratio variants, including requests in Japanese. Skip snow data lookups and unrelated video editing.
---

# Powdercrawl Promo

Use only the videos attached or explicitly selected for this request. If none are available, ask for footage. Work locally and answer in the user's language.

## Select highlights

Review the motion and audio. Choose the strongest moments, typically 5–7 seconds of live action in total. Follow any requested duration or time ranges. A single shot works. With multiple angles, try cutting from the drop into the turn and snow plume.

Set `SKILL` to the directory containing this file. Use Python 3.9+, FFmpeg with libx264 and AAC, and ffprobe. The renderer needs no additional Python packages or fonts.

Inspect each input with a 12-frame contact sheet. Read the printed sample times left to right, row by row. Inspect promising sections more closely before cutting.

```sh
python3 "$SKILL/scripts/render.py" --sheet "$VIDEO_A" --sheet "$VIDEO_B"
```

## Render

Use one or more `--clip FILE START END` arguments in playback order. Replace these example paths and times in seconds with the chosen excerpts.

```sh
python3 "$SKILL/scripts/render.py" --clip "$VIDEO_A" 1.2 3.9 --clip "$VIDEO_B" 3.2 6.6
```

- Keep the two opening phrases over the footage. **Find your next** uses Geist 500 in `#0b3a4a`. **powder day.** uses Geist 600 with an animated gradient from `#076f97` to `#0b8a8f`. The artwork is bundled. Keep the copy minimal.
- Default to portrait 9:16 and landscape 16:9. If the user requests particular ratios, render only those with one `--ratio 4:5` argument per ratio. Preserve the original 104-frame snowflake, Powdercrawl wordmark and powdercrawl.com animation at 30 fps. The renderer centers that footage for custom ratios.
- Keep the rider in frame with e.g. `--focus 2 0.50,0.42 0.50,0.65`. The clip number starts at 1. Coordinates are fractions from the top left. Multiple points interpolate at equal intervals. Adjust the vertical positions of the two phrases with `--title-y 0.28 0.35`. Run ratios separately when framing needs differ.
- Keep the ski sounds quiet with subdued wind and no music. Avoid speech and music when choosing cuts. Use `--silence 2` to mute clip 2 or `--mute` for silence throughout. Filters alone cannot remove voices. Keep silent inputs silent. The mix targets about −33 LUFS with peaks below approximately −17 dBTP and fades out before the logo.
- Outputs go to a timestamped directory under `dist/promo/`. Use `--out "$OUTPUT_DIR"` for another destination. Choose a fresh folder if files already exist.

## Review and deliver

Use `--sheet` on each finished MP4. Check the text, framing, action, logo and URL. Check audio levels and listen for unwanted sounds. Adjust and render again when needed. Return local MP4 links labeled by aspect ratio. Publish only when explicitly requested.
