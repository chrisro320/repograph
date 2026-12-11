# Ternline Field Atlas

Ternline is a fictional coastal survey team's offline atlas for mapping tidal stations, checking instruments, and sharing charts from the field.

[Start with the atlas overview](docs/design/overview.md) or [read the field checklist](docs/design/field-checklist.md). This miniature repository is an example input for `repograph serve examples/demo-project`.

All artwork is procedural and original. The mock generator, `bash web/mock/make-media.sh`, replays a fictional Git history in a temporary repository; use `bash web/mock/make-media.sh --refresh-art` to recreate the source media as well. The generator uses Git, Python 3.11+, Pillow, FFmpeg (with libx264), and a locally built Repograph CLI (override it with `REPOGRAPH_BIN`). Intentional review findings include a retired link, a mislabeled image, and a copied build artifact.
