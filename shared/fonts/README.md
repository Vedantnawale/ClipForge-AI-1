# Bundled fonts

These font files are used for captions and titles, in the export (libass reads
this folder through `fontsdir`) and in the editor (loaded with `@font-face`).

All of them come from the Google Fonts repository and are free to use and
redistribute: Special Elite and Permanent Marker under the Apache License 2.0,
every other family under the SIL Open Font License 1.1.

After adding or removing a file run `node shared/scripts/font-metrics.mjs`,
which rewrites `shared/fontMetrics.js`. Use the regular / bold / italic files
of a family (not SemiBold, ExtraBold…): libass matches a family by its plain
name plus a bold or italic flag.
