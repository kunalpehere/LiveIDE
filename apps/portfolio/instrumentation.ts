// Turbopack uses the shared dependency root. Give the portfolio its own
// startup hook so it never loads the authenticated app's runtime validation.
export function register() {}
