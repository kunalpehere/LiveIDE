# Local Setup

## Requirements

Use Node.js 22 and npm. Browser execution requires a WebContainer-compatible browser with cross-origin isolation. For the full application, use a dedicated MongoDB replica set for persistent development and a separate test database for automated browser or recovery scenarios.

## Portfolio demo

From the repository root in a clean shell, install the locked dependencies and start the independent portfolio app.

```bash
npm ci --include=dev --ignore-scripts
npm --prefix apps/portfolio run dev -- --hostname localhost --port 3812
```

For a local production run, stop the development server first, then use:

```bash
npm --prefix apps/portfolio run build
npm --prefix apps/portfolio run start -- --hostname localhost --port 3812
```

In Windows PowerShell, use `npm.cmd` for the same commands. Open `http://localhost:3812` in a current desktop Chromium browser and select **Try Live Demo**. The app needs no environment file, database, OAuth credentials, or collaboration service. The build prepares local Monaco assets and the React starter. **Run** boots WebContainer and installs starter packages using the browser's network. **Save all** writes to browser storage, and **Export ZIP** includes current unsaved edits.

## Complete application installation

```bash
npm ci
npm run prisma:generate
```

Create an ignored `.env.local` using [the environment template](.env.example). Keep actual credentials outside Git.

## Choose a local mode

| Setting | Temporary guest walkthrough | Persistent workspace |
| --- | --- | --- |
| `ENABLE_MOCK_DB` | `true` | `false` |
| `AUTH_SECRET` | Independently generated random value | Independently generated random value |
| `DATABASE_URL` | Leave unset | MongoDB replica-set URI with the intended database |
| OAuth provider | Guest sign-in in development | Configure a Google or GitHub ID/secret pair |

Use a password manager or the following command in a private terminal to generate a secret.

```bash
node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
```

For Google OAuth, register `http://localhost:3000/api/auth/callback/google`. For GitHub OAuth sign-in, register `http://localhost:3000/api/auth/callback/github`. Set the local application origin consistently in `AUTH_URL` and your provider configuration. GitHub repository browsing, import, and publishing require a separate OAuth application and repository connection.

Verify that the configured MongoDB replica set has a writable primary. For a **new** development database, confirm the URI names the intended database and then initialize its schema. The explicit environment file also supplies the URI to the Prisma CLI.

```bash
node --env-file=.env.local ./node_modules/prisma/build/index.js db push
```

Skip schema initialization for guest mode or an already initialized database. Start the app and open `http://localhost:3000`.

```bash
npm run dev
```

Guest projects are stored in memory and disappear when the application process stops.

## Optional real-time collaboration

Use persistent mode. In `.env.local`, set `NEXT_PUBLIC_COLLABORATION_URL=ws://localhost:1234`, `COLLABORATION_APP_URL=http://localhost:3000`, and a separate random `COLLABORATION_SECRET`. The application and collaboration server need the same collaboration secret. Keep the service bound to loopback for local use. Start the application, then run the following command in a second terminal.

```bash
node --env-file=.env.local scripts/collaboration-server.mjs
```

For an orderly shutdown, stop the collaboration process first and keep Next.js and MongoDB available while its final snapshot completes. A logged `unconfirmed` outcome requires checking the persisted checkpoint before assuming the latest shared state is durable.

## Optional AI

Set `AI_ENABLED=true`, `AI_PROVIDER=ollama`, `AI_PROVIDER_URL`, and `AI_MODEL` after starting a compatible Ollama endpoint and installing the model. Requests can send selected code and prompts to the configured provider. Leave this feature disabled if it is not needed.

## Production configuration

Supply credentials through private environment configuration. Use real MongoDB and OAuth, keep mock and collaboration test modes off, and use different authentication and collaboration secrets. When collaboration is enabled, configure an HTTPS application backchannel and a WSS endpoint trusted by clients. Start the database, application, and standalone collaboration service in dependency order. Configure a TLS reverse proxy or equivalent trusted ingress for the service and backchannel.

```bash
npm run build
npm run start
```

The public WebSocket URL is embedded at build time. Standalone collaboration hosting and a restricted Atlas connection on Vercel still require verification. See the [architecture overview](docs/architecture.md) and [verification summary](docs/verification.md).
