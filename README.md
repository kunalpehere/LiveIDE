<div align="center">
  <h1>LiveIDE</h1>
  <p><strong>AI-Powered Collaborative Coding Platform</strong></p>
  <p>Edit, run, and preview web projects together in a shared browser workspace.</p>
  <p>
    <img alt="Next.js" src="https://img.shields.io/badge/Next.js-111827?style=flat-square&amp;logo=nextdotjs&amp;logoColor=white">
    <img alt="React" src="https://img.shields.io/badge/React-111827?style=flat-square&amp;logo=react&amp;logoColor=61DAFB">
    <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-111827?style=flat-square&amp;logo=typescript&amp;logoColor=3178C6">
    <img alt="Tailwind CSS" src="https://img.shields.io/badge/Tailwind%20CSS-111827?style=flat-square&amp;logo=tailwindcss&amp;logoColor=38BDF8">
    <img alt="MongoDB" src="https://img.shields.io/badge/MongoDB-111827?style=flat-square&amp;logo=mongodb&amp;logoColor=47A248">
    <img alt="Prisma" src="https://img.shields.io/badge/Prisma-111827?style=flat-square&amp;logo=prisma&amp;logoColor=white">
    <img alt="Yjs" src="https://img.shields.io/badge/Collaboration-Yjs-111827?style=flat-square">
    <img alt="WebContainers" src="https://img.shields.io/badge/Runtime-WebContainers-111827?style=flat-square">
    <img alt="624 tests passed in local verification" src="https://img.shields.io/badge/Tests-624%20passed-15803D?style=flat-square">
    <a href="LICENSE"><img alt="MIT license for LiveIDE project code" src="https://img.shields.io/badge/License-MIT-111827?style=flat-square"></a>
  </p>
</div>

## Application Showcase

![LiveIDE landing page](docs/images/liveide-landing.png)

*The LiveIDE landing page with a preview of the collaborative workspace.*

## Overview

LiveIDE includes a complete collaborative application and an independent portfolio demo. Both provide a browser-based development environment with Monaco, a file explorer, a terminal, and live previews.

### Complete application

- Edit code in Monaco and create, rename, or organize files and folders in the project explorer.
- Collaborate in real time using Yjs over WebSockets, with remote cursors, selections, presence, and Follow mode.
- Run development servers and commands in browser-based WebContainers with integrated xterm.js terminals.
- Sign in with Google or GitHub and share workspaces through invitations with Owner, Editor, and Viewer permissions.
- Save projects to MongoDB with version-aware conflict handling and restorable snapshots.
- Use Shared Runtime and Collaborative Notes in a shared workspace.
- Connect GitHub for repository browsing, import, and publishing.
- Enable Ollama for optional AI chat and on-demand inline suggestions with a configured model.

### Portfolio demo

Open a React TypeScript starter without an account. Edit files and folders, run commands in the browser terminal, and see changes in the live preview. Save the project to IndexedDB in the current browser, recover unsaved work after a same-tab refresh, reset to the starter, or download a ZIP with your current edits.

The demo has no account-based cloud storage, real-time collaboration, or hosted AI. See the [portfolio demo setup](SETUP.md#portfolio-demo) to run it locally.

## Tech Stack

| Layer | Technology |
| --- | --- |
| Frontend | Next.js App Router, React, TypeScript |
| Styling | Tailwind CSS, Radix UI |
| Backend | Next.js route handlers and server actions, Node.js |
| Database and ORM | MongoDB, Prisma |
| Authentication | Auth.js with Google or GitHub OAuth |
| Editor | Monaco Editor |
| Browser runtime | WebContainers, xterm.js |
| Real-time collaboration | Yjs, standalone WebSocket service |
| Client state | Zustand |
| Testing | Vitest, Testing Library, Playwright |

## Project Structure

```text
app/                    Pages, route handlers, and layouts
apps/portfolio/         Independent portfolio demo
components/             Shared UI components
features/               Editor, runtime, dashboard, and integrations
lib/                    Shared server and client modules
prisma/                 MongoDB schema
scripts/                Build, collaboration, and verification utilities
starter-templates/      Starter projects
tests/ and e2e/         Automated regression coverage
docs/                   Architecture and verification documentation
```

## Getting Started

Use Node.js 22 and npm. For persistent workspaces, configure a MongoDB replica set and a Google or GitHub OAuth provider. For a temporary local walkthrough, use development guest mode with in-memory storage.

```bash
npm ci
npm run prisma:generate
```

Follow the [setup guide](SETUP.md) to configure the environment and, if using a new database, initialize the schema. Then start the app.

```bash
npm run dev
```

Open `http://localhost:3000`. Real-time collaboration requires the separate WebSocket service. Browser execution requires a compatible browser and cross-origin isolation.

## Testing

Local verification covered **90 suites**. **624 tests passed**, five database-recovery tests were skipped because they require an isolated fixture, and zero failures remained. TypeScript and ESLint checks passed.

```bash
npm test
npm run typecheck
npm run lint
```

See the [verification summary](docs/verification.md) for browser, persistence, and security coverage.

## License

LiveIDE project material that its copyright holder has the authority to license is available under the [MIT License](LICENSE). Third-party components, assets, and trademarks remain subject to their respective terms. See [Third-Party Notices](docs/third-party-notices.md).
