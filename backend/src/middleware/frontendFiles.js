// The ONLY static files this server hands out: the frontend. The repository root also holds the backend, documents, reports and tooling, so this is an ALLOW list — a new folder or file
// is private until it is named here. Allowed: a page at the root (`/app`, `/app.html`) and web files inside js/, css/ and vendor/. API routes are not touched: they are mounted before this.
import express from 'express';

const FOLDERS = new Set(['js', 'css', 'vendor']);
const TYPES = new Set(['js', 'mjs', 'css', 'json', 'map', 'txt', 'png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'ico', 'woff', 'woff2', 'ttf', 'wasm', 'glb', 'webmanifest']);

/** Judged on the path as the static server will open it: percent-decoded once. Anything unusual (dot segments, empty segments, backslashes, trailing dots or spaces) is refused. */
export function isFrontendPath(rawPath) {
  let p; try { p = decodeURIComponent(rawPath); } catch { return false; }
  if (!p.startsWith('/') || /[\\\0:]/.test(p)) return false;
  const parts = p.slice(1).split('/');
  if (parts.some((s) => !s || s.startsWith('.') || /[. ]$/.test(s))) return false;
  if (parts.length === 1) return /^[A-Za-z0-9_-]+(\.html)?$/.test(parts[0]);
  const ext = parts.at(-1).includes('.') ? parts.at(-1).split('.').pop().toLowerCase() : '';
  return FOLDERS.has(parts[0]) && TYPES.has(ext);
}

/** The static frontend of `root`. Everything that is not allowed falls through to the application's 404. */
export function serveFrontend(root, options = { extensions: ['html'], cacheControl: false }) {
  const files = express.static(root, { ...options, redirect: false, dotfiles: 'ignore', index: false });
  return (req, res, next) => (isFrontendPath(req.path) ? files(req, res, next) : next());
}
