// What the hosts sessions.ts serves share: the pages', the frames' hosts and the images host

// What a host answers for one request: the bytes, their type and the CSP they load under
export type Served = { bytes: Uint8Array, type: string, csp: string }

// A host main serves the editor session from, faked in the tests
export type ServedHost = { serve(url: string): Served | null | Promise<Served | null> }

// An icon or a note's image is one the editor page shows with an img element, where no script in it runs. An SVG opened
// as a document runs nothing either and loads nothing
export const IMAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'"

// The content type each extension is served under, by a page's host and a plugin's. What each host serves at all is
// its own pattern's to say
export const CONTENT_TYPES: Readonly<Record<string, string>> = Object.freeze({
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  woff2: 'font/woff2',
})
