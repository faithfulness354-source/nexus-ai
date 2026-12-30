'use client';

import { useEffect, useState } from 'react';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { looksLikeHtml, promoteImages } from '@/lib/rich-text';
import { cn } from '@/lib/utils';

marked.setOptions({ gfm: true, breaks: true });

/** Markdown and/or HTML → sanitized HTML, with `<img>` tags kept. Browser only (DOMPurify needs the DOM). */
export function renderRich(source: string): string {
  const raw = source ?? '';
  const promoted = promoteImages(raw);
  const html = looksLikeHtml(raw)
    ? promoted
    : marked.parse(promoted, { async: false }) as string;
  const config = {
    ADD_TAGS: ['img'],
    ADD_ATTR: ['target', 'src', 'alt', 'title', 'width', 'height'],
    FORBID_TAGS: ['script', 'style', 'iframe', 'form', 'input', 'object', 'embed'],
  };
  const clean = DOMPurify.sanitize(html, config);
  // Re-sanitize after rewriting so reparsed markup cannot reintroduce anything unsafe.
  return /<img\b/i.test(clean) ? DOMPurify.sanitize(unclipImages(clean), config) : clean;
}

const IMPORTANT_DECL = /[^;:{}]+:[^;{}]*!\s*important[^;]*;?/gi;
const IMAGE_LAYOUT = ['object-fit', 'object-position', 'max-width', 'min-width', 'min-height', 'clip-path', 'clip', 'mask', 'mask-image', '-webkit-mask', '-webkit-mask-image', 'transform', 'translate', 'rotate', 'scale', 'zoom', 'position', 'inset', 'top', 'right', 'bottom', 'left', 'flex', 'flex-shrink', 'flex-basis'];
const WRAPPER_LAYOUT = ['overflow', 'overflow-x', 'overflow-y', 'height', 'max-height', 'max-width', 'min-width', 'aspect-ratio', 'clip-path', 'clip', 'mask', 'mask-image', '-webkit-mask', '-webkit-mask-image', 'transform', 'translate', 'rotate', 'scale', 'zoom', 'contain', 'content-visibility', 'inset', 'top', 'right', 'bottom', 'left', 'grid-template-rows', 'grid-auto-rows', 'flex-wrap', 'flex-shrink', '-webkit-line-clamp', 'line-clamp'];

function relax(el: HTMLElement, props: string[]) {
  const raw = el.getAttribute('style');
  if (!raw) return;
  // Inline !important beats every stylesheet rule, so drop those declarations first.
  el.setAttribute('style', raw.replace(IMPORTANT_DECL, ''));
  const style = el.style;
  for (const prop of props) style.removeProperty(prop);
  for (const side of ['top', 'right', 'bottom', 'left']) {
    if (style.getPropertyValue(`margin-${side}`).trim().startsWith('-')) style.removeProperty(`margin-${side}`);
  }
  if (el.tagName !== 'IMG' && /absolute|fixed/.test(style.position)) style.removeProperty('position');
}

/** Removes authored layout that would crop an image. Only the rendered copy changes. */
function unclipImages(html: string): string {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const seen = new Set<Element>();
  for (const img of Array.from(tpl.content.querySelectorAll('img'))) {
    relax(img, IMAGE_LAYOUT);
    for (let el = img.parentElement; el && !seen.has(el); el = el.parentElement) {
      seen.add(el);
      relax(el, WRAPPER_LAYOUT);
      el.removeAttribute('height');
    }
  }
  return tpl.innerHTML;
}

let hooked = false;
function hookLinks() {
  if (hooked) return;
  hooked = true;
  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    if (node.tagName === 'A') {
      node.setAttribute('target', '_blank');
      node.setAttribute('rel', 'noopener noreferrer nofollow');
    }
  });
}

/** Renders a character bio/definition that may contain HTML styling, Markdown, or both. */
export function RichContent({ content, className }: { content: string; className?: string }) {
  const [html, setHtml] = useState<string | null>(null);

  useEffect(() => {
    let cancel = false;
    queueMicrotask(() => {
      if (cancel) return;
      hookLinks();
      try {
        setHtml(renderRich(content));
      } catch (err) {
        console.error('Failed to render rich text:', err);
        setHtml(null);
      }
    });
    return () => { cancel = true; };
  }, [content]);

  if (html === null) {
    return <div className={cn('rich-content whitespace-pre-wrap', className)}>{content.replace(/<[^>]+>/g, '')}</div>;
  }
  return <div className={cn('rich-content', className)} dangerouslySetInnerHTML={{ __html: html }} />;
}
