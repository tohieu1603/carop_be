// Markdown → sanitized HTML for blog content (S14 stored XSS mitigation).
// marked parses CommonMark to HTML, DOMPurify (with jsdom backend) strips
// disallowed tags/attrs and validates href/src schemes & hosts.
import { marked } from 'marked';
import DOMPurify from 'isomorphic-dompurify';

// Tags + attrs whitelist per phase 13 spec.
const ALLOWED_TAGS = [
  'a', 'p', 'h1', 'h2', 'h3', 'h4',
  'ul', 'ol', 'li', 'blockquote',
  'code', 'pre', 'em', 'strong',
  'img', 'br', 'hr',
];

const ALLOWED_ATTR = ['href', 'src', 'alt', 'title'];

// href schemes allowed for anchors.
const HREF_SCHEMES = new Set(['http:', 'https:', 'mailto:']);

// Image src allowlist — read once from BLOG_IMAGE_DOMAINS env (comma-sep).
// Empty list (default in dev) means "https only, any host".
const imageHosts = (process.env.BLOG_IMAGE_DOMAINS ?? '')
  .split(',')
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);

function isAllowedImgSrc(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  if (imageHosts.length === 0) return true;
  return imageHosts.includes(url.hostname.toLowerCase());
}

function isAllowedHref(raw: string): boolean {
  // Allow same-document anchors.
  if (raw.startsWith('#') || raw.startsWith('/')) return true;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  return HREF_SCHEMES.has(url.protocol);
}

let hooksInstalled = false;
function installHooks(): void {
  if (hooksInstalled) return;
  hooksInstalled = true;
  // Strip event handlers + inline style — belt-and-suspenders on top of allowlist.
  DOMPurify.addHook('uponSanitizeAttribute', (_node, data) => {
    const name = data.attrName.toLowerCase();
    if (name === 'style' || name.startsWith('on')) {
      data.keepAttr = false;
      return;
    }
    if (name === 'href') {
      if (!isAllowedHref(data.attrValue)) data.keepAttr = false;
      return;
    }
    if (name === 'src') {
      if (!isAllowedImgSrc(data.attrValue)) data.keepAttr = false;
      return;
    }
  });
}

marked.setOptions({
  gfm: true,
  breaks: false,
});

export function renderMarkdown(md: string): string {
  installHooks();
  // marked is sync when given a string and no async extensions.
  const rawHtml = marked.parse(md, { async: false }) as string;
  return DOMPurify.sanitize(rawHtml, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    FORBID_TAGS: ['script', 'iframe', 'style', 'object', 'embed', 'form'],
    FORBID_ATTR: ['style'],
    ALLOW_DATA_ATTR: false,
    KEEP_CONTENT: true,
  });
}

// Words → minute reading time. Strips HTML/markdown crudely and counts whitespace
// separated tokens. Rounded up; 1 min minimum for non-empty content.
export function readTimeMinutes(content: string): number {
  const text = content.replace(/[`*_>#\-\[\]()!]/g, ' ').replace(/<[^>]+>/g, ' ');
  const words = text.split(/\s+/).filter(Boolean).length;
  if (words === 0) return 0;
  return Math.max(1, Math.ceil(words / 200));
}
