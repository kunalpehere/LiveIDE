# Architecture

LiveIDE uses a Next.js application for authenticated workspaces, a standalone Node.js service for real-time collaboration, and MongoDB for persistent state. Supported web projects run in a WebContainer inside each collaborator's browser.

| Component | Responsibility |
| --- | --- |
| Next.js, React, TypeScript | Workspace UI, dashboard, route handlers, and server actions |
| Auth.js | Google or GitHub sign-in and server-side sessions |
| Monaco and Zustand | File editing, path-keyed models, workspace drafts, and UI state |
| WebContainers and xterm.js | Per-browser development processes, terminals, and previews |
| Yjs and WebSockets | Room-based document updates, remote awareness, and presence |
| Prisma and MongoDB | Project files, versions, history, memberships, invitations, and collaboration checkpoints |

## Editing and persistence

Next.js authorizes access to the project and returns its stored file tree. Local drafts can update a browser preview before an explicit save. Saves compare the expected file version with the persisted version to prevent a stale client from overwriting newer changes. Snapshots capture saved project content and support restoration.

## Collaboration and permissions

Next.js issues scoped collaboration tokens to authorized users. The standalone service validates the token and revalidates access through the application. Owners manage access, Editors can edit and run projects, and Viewers can read and observe collaborators. A revoked connection cannot authorize further updates. Yjs checkpoints are separate from explicit project saves. For an orderly shutdown, keep the application and database available until final snapshot acknowledgment handling completes.

## Runtime and hosting

Browser execution needs a compatible browser and cross-origin isolation. Each eligible user runs an independent runtime. Shared runtime status lets collaborators observe opted-in activity. The WebContainer SDK boot wait is bounded separately from dependency installation and development server startup.

Production disables guest authentication and mock storage. The application requires real OAuth and a MongoDB replica set. Secure collaboration requires trusted WSS client connections and an HTTPS application backchannel. A complete Vercel-hosted topology, including the standalone collaboration service and restricted Atlas connectivity, remains unverified.

[Setup](../SETUP.md) · [Verification](verification.md) · [Third-party notices](third-party-notices.md)
