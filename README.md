# HopHDND WebApp

GitHub Pages serves the generated **`index.html` at the repository root**. Source code, tests, configuration and documentation live under **`source/`**.

## Automatic frontend publication (01/12/2026)

Source changes pushed to `main` automatically run [the publish workflow](.github/workflows/publish-pages.yml). No per-commit approval, variable update or **Run workflow** click is required. The optional manual run is only for a retry or a full verification. The workflow runs TypeScript checks, unit tests and a public Spark build; scoped QA avoids unrelated browser and emulator work for audited presentation changes. Unknown, new, data, auth, shared contract or workflow changes retain full QA. Refinements of the existing quick-report modules can use the report-only lane if their imports and read-only boundaries stay intact.

The last published source in `version.json` is the comparison baseline, not just the latest commit. Failed checks leave the existing published assets in place. The final push is non-force and checks that main still matches the tested source SHA. Older hashed assets remain available to cached browser HTML. Pull requests use QA selection, not an approval prediction gate.

The existing one-time `HOPHDND_SPARK_PRODUCTION_CONFIRMED` cutover and the separate direct-status-CAS production Rules hash verification remain unchanged. Publishing **never deploys Firebase Rules, changes authorization or writes production data**. Local operator artifacts are never included. The retired per-release owner SHA approval helper and historical classifier tests remain for compatibility with archived checks and scope analysis; they no longer gate this WebApp publisher.

To develop locally: `cd source && npm ci && npm run dev`. To build manually: `cd source && npm run build:pages`. Never edit the bundled HTML as a substitute for TypeScript.

For architecture and status, see [source docs](source/docs/README.md) and [current state](source/docs/CURRENT_STATE.md). This repository is **not automatically synchronized back to the user's Windows / Google Drive workspace**; Firebase Rules and Sheets business data are managed separately.
