# Third-Party Notices

## Browser-distributed editor assets

`scripts/prepare-monaco.mjs` copies Monaco's scripts and workers and packages React type declarations and `csstype` for the browser. The installed versions of all three packages use MIT terms. Their copyright and license texts must accompany the copied material. The script writes the following notices verbatim into `public/monaco/notices/` during asset generation.

- `monaco-editor-LICENSE.txt` and `monaco-editor-ThirdPartyNotices.txt`
- `types-react-LICENSE.txt`
- `csstype-LICENSE.txt`
- `lucide-react-LICENSE.txt` for the UI icons, including the installed Lucide notice for Feather-derived portions
- `shadcn-ui-MIT.txt` for shadcn/ui-derived source in `components/ui/`. The [upstream MIT notice](licenses/shadcn-ui-MIT.txt) is also included in the repository.

Keep the notices with the generated assets when publishing a build. Dependency licenses remain with their upstream packages. Framework and service logos may be subject to separate trademark terms.

The portfolio demo uses fflate under the MIT License for browser-only ZIP exports. Its build copies the installed license into `public/monaco/notices/fflate-MIT.txt` in the portfolio app. [fflate](https://github.com/101arrowz/fflate)

## Next.js starter assets

The favicon at `app/favicon.ico` and `public/file.svg`, `public/globe.svg`, `public/next.svg`, `public/vercel.svg`, and `public/window.svg` match the corresponding files from the Next.js `v15.3.3` starter template. The [upstream MIT copyright and permission notice](../public/licenses/next-template-MIT.txt) accompanies these files in the repository and the public asset distribution.

## Framework artwork

- `public/angular-2.svg` is the unmodified legacy Angular shield by Google, available under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). It identifies the Angular starter. [Original artwork](https://github.com/angular/angular/blob/17.3.0/aio/src/assets/images/logos/angular/angular.svg) · [Archived Angular press kit](https://github.com/angular/angular/blob/17.3.0/aio/content/marketing/presskit.html)
- `public/hono.svg` is the standard flame from the Hono website repository. Copyright (c) 2021 - present, Yusuke Wada and Hono contributors. The [upstream MIT notice](../public/licenses/hono-website-MIT.txt) accompanies the artwork. [Original artwork](https://github.com/honojs/website/blob/192cc118a00d87e823409bccf4a3c12c4979699d/public/images/logo.svg)

Framework marks are used for identification. Artwork licenses do not grant trademark rights.

## Workspace illustrations and icons

| File | Source and terms |
| --- | --- |
| `public/expressjs-icon.svg` | Lucide `Server` glyph with an original background. The installed Lucide ISC and Feather attribution notice is embedded in the SVG. |
| `public/nextjs-icon.svg` | Lucide `PanelsTopLeft` glyph with an original background. The installed Lucide ISC and Feather attribution notice is embedded in the SVG. |
| `public/vuejs-icon.svg` | Lucide `Layers` glyph with an original background. The installed Lucide ISC and Feather attribution notice is embedded in the SVG. |
| `public/react.svg` | Original cyan UI tile under the LiveIDE MIT License. |
| `public/login.svg` | Original coding workspace and sign-in illustration under the LiveIDE MIT License. |
| `public/logo.svg` | Original assistant terminal glyph under the LiveIDE MIT License. |

The template selector uses generic icons alongside the framework names.

## Project licensing

The [MIT License](../LICENSE) applies to LiveIDE project material that its copyright holder has the authority to license. Third-party code, starter material, graphics, and trademarks retain their own terms and attribution requirements. Presence in the repository does not grant permission to redistribute a third-party work.

## Runtime service terms

The WebContainer client packages carry separate package licenses. Commercial production use of the hosted WebContainer API is governed by the provider's service terms. [WebContainer commercial usage](https://webcontainers.io/enterprise)
