# Verification

| Check | Result |
| --- | --- |
| Vitest | 90 suites and 629 distinct cases. 624 passed, five skipped, and zero unresolved failures. Four Notes tests passed in a focused rerun after correcting their Monaco test fixture. |
| Static checks | TypeScript, collaboration-service TypeScript, ESLint, and Git whitespace checks passed. |
| Local production | The verified build served the app against a writable MongoDB replica set with Google OAuth, trusted HTTPS/WSS, and production guest and mock modes disabled. |
| Browser runtime | An authenticated Editor brought a React TypeScript starter to preview and terminal readiness in Chrome. |
| Collaboration and storage | Browser verification covered bidirectional edits, presence, remote selections, stale-save rejection, and version-aware saves. Read-only checks confirmed that persisted content and the Yjs checkpoint matched. |
| Authorization | Browser and automated checks covered workspace roles, automatic permission updates, and revocation. Focused production checks confirmed denial of anonymous and invalid-token WSS handshakes and a disallowed Origin. |

The skipped database-recovery tests require a dedicated restore fixture. Deterministic offline convergence and final snapshot acknowledgment and failure handling passed controlled wire tests. A fresh acknowledged live shutdown of the corrected service remains unverified. Hosted authentication, storage, and collaboration remain unverified.

Run ordinary tests with `npm test`. Run `npm run typecheck` and `npm run lint` for static checks. For Playwright, install the configured browser and use disposable storage. Read the browser configuration before running production scenarios so their loopback database and generated artifacts are isolated from any persistent development data.
