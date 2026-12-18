import { useEffect } from 'react';

const CANONICAL_ORIGIN = 'https://gitg.xyz';
const DEFAULT_DESCRIPTION =
  'Explore any GitHub repository as an interactive WebGL dependency graph with blast-radius traces and fact-grounded answers.';

export interface DocumentSeoInput {
  readonly title: string;
  readonly description?: string | null;
  readonly robots?: string;
  readonly canonicalPath?: string;
}

function normalizeDescription(raw: string | null | undefined): string {
  const cleaned = raw?.replace(/\s+/g, ' ').trim() ?? '';
  if (cleaned.length === 0) return DEFAULT_DESCRIPTION;
  if (cleaned.length <= 160) return cleaned;
  return `${cleaned.slice(0, 159).trimEnd()}…`;
}

function upsertMeta(attr: 'name' | 'property', key: string, content: string): void {
  let tag = document.head.querySelector(`meta[${attr}="${key}"]`);
  if (tag === null) {
    tag = document.createElement('meta');
    tag.setAttribute(attr, key);
    document.head.appendChild(tag);
  }
  tag.setAttribute('content', content);
}

function upsertCanonical(href: string): void {
  let link = document.head.querySelector('link[rel="canonical"]');
  if (link === null) {
    link = document.createElement('link');
    link.setAttribute('rel', 'canonical');
    document.head.appendChild(link);
  }
  link.setAttribute('href', href);
}

/** Keeps document `<head>` SEO metadata synchronized across client-side navigations. */
export function useDocumentSeo(seo: DocumentSeoInput | null): void {
  const title = seo?.title;
  const description = seo === null ? undefined : normalizeDescription(seo.description);
  const robots = seo?.robots ?? 'index, follow';
  const canonicalUrl =
    seo === null
      ? undefined
      : `${CANONICAL_ORIGIN}${(seo.canonicalPath ?? '/').startsWith('/') ? (seo.canonicalPath ?? '/') : `/${seo.canonicalPath}`}`;

  useEffect(() => {
    if (title === undefined || description === undefined || canonicalUrl === undefined) return;
    document.title = title;
    upsertMeta('name', 'description', description);
    upsertMeta('name', 'robots', robots);
    upsertMeta('property', 'og:title', title);
    upsertMeta('property', 'og:description', description);
    upsertMeta('property', 'og:url', canonicalUrl);
    upsertMeta('name', 'twitter:title', title);
    upsertMeta('name', 'twitter:description', description);
    upsertCanonical(canonicalUrl);
  }, [title, description, robots, canonicalUrl]);
}
