import { DEFAULT_SITE_ORIGIN, normalizeSeoDescription } from '@shared/seo';
import { useEffect } from 'react';

export interface DocumentSeoInput {
  readonly title: string;
  readonly description?: string | null;
  readonly robots?: string;
  readonly canonicalPath?: string;
}

function upsertHeadElement(
  selector: string,
  create: () => HTMLElement,
  apply: (el: HTMLElement) => void,
): void {
  let element = document.head.querySelector<HTMLElement>(selector);
  if (element === null) {
    element = create();
    document.head.appendChild(element);
  }
  apply(element);
}

function upsertMeta(attr: 'name' | 'property', key: string, content: string): void {
  upsertHeadElement(
    `meta[${attr}="${key}"]`,
    () => {
      const meta = document.createElement('meta');
      meta.setAttribute(attr, key);
      return meta;
    },
    (meta) => meta.setAttribute('content', content),
  );
}

function upsertCanonical(href: string): void {
  upsertHeadElement(
    'link[rel="canonical"]',
    () => {
      const link = document.createElement('link');
      link.setAttribute('rel', 'canonical');
      return link;
    },
    (link) => link.setAttribute('href', href),
  );
}

/** Keeps document `<head>` SEO metadata synchronized across client-side navigations. */
export function useDocumentSeo(seo: DocumentSeoInput | null): void {
  const title = seo?.title;
  const description = seo === null ? undefined : normalizeSeoDescription(seo.description);
  const robots = seo?.robots ?? 'index, follow';
  const rawPath = seo?.canonicalPath ?? '/';
  const canonicalUrl =
    seo === null
      ? undefined
      : `${DEFAULT_SITE_ORIGIN}${rawPath.startsWith('/') ? rawPath : `/${rawPath}`}`;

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
