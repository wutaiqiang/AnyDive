# Offline Hanzi stroke-center data

Derived from `hanzi-writer-data@2.0.1` (npm tarball SHA-1
`09ce12eb1c47d86aeb33313e622f17ba5cbac1ad`), which derives from Make Me a Hanzi
and Arphic fonts. **Data is under the Arphic Public License, not the app's MIT
license.** The complete license is reproduced in `ARPHICPL.TXT`.

Sources:
- https://github.com/chanind/hanzi-writer-data
- https://github.com/skishore/makemeahanzi

AnyDive modification (2026-12-25): retained only each character's `medians`
in original stroke order, keyed by character, compact JSON compressed with gzip
(mtime=0). No stroke outlines, executable code, or runtime downloads. The JS
renderer converts center lines to its existing bounded numeric pen paths.

This is handwriting-like center-line animation, not calligraphic font outlines.
Unavailable characters produce an explicit error; they are not silently omitted
or substituted with pinyin. The app's 32-character / 256-scene-stroke limits apply.
