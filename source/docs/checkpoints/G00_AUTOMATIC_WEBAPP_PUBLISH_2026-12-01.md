# Automatic WebApp publication — 01/12/2026

Owner approved removing per-release manual Run workflow approvals. A push to main automatically builds and publishes the frontend after TypeScript, unit tests, selected browser/emulator QA and public bundle checks. Manual dispatch is optional retry/full QA only. No per-SHA approval variable is read by the publisher.

- Compare the candidate with the published source receipt, validate ancestry and keep exact-main, non-force push protection.
- Existing quick report refinements skip unrelated browser/emulator work only when their file and source boundaries qualify. Unknown and security-related changes run full QA.
- Keep production Spark cutover and direct-status Rules hash guards. Never deploy Rules or write Firebase from this workflow.
- Preserve cached hashed assets and the old working version on failures.
- Keep historical release policy helpers for existing regression and scope tests; remove their owner-approval role from live publishing and PR prediction.
