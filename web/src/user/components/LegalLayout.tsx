import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { FeatureCopy } from '@shared/i18n/FeatureCopy';
import { privacyCopy, termsCopy } from '../i18n/legalCopy';
import type { useLegalConfig } from '@shared/query/publicConfig';
import { LoadingState, PageHeader } from '@shared/components/States';
import { Button, Fold, Note } from '@shared/components/ui';
import { LegalSections } from './LegalSections';
import './legal-layout.css';

interface Heading {
  id: string;
  text: string;
  level: string;
}

/** The translated document sets its own paragraph breaks. Site overrides use Markdown. */
export function LegalParagraphs({ children }: { children: string }) {
  return children.split('\n\n').map((text, index) => <p key={index}>{text}</p>);
}

interface DocumentProps {
  documentKey: 'privacy' | 'terms';
  children: ReactNode;
}

const documentCopy = {
  privacy: {
    title: 'user.legal.privacy.title',
    intro: 'user.legal.privacy.intro',
    notice: 'user.legal.privacy.notice',
  },
  terms: {
    title: 'user.legal.terms.title',
    intro: 'user.legal.terms.intro',
    notice: 'user.legal.terms.notice',
  },
};

interface LegalProps extends DocumentProps {
  config: ReturnType<typeof useLegalConfig>;
  authoritativeName: string;
}

export function LegalDocument(props: LegalProps) {
  const { documentKey, config } = props;
  const { i18n } = useTranslation();
  const { data } = config;
  const privacy = documentKey === 'privacy';
  const en = privacy ? data?.legalPrivacyOverrideEn : data?.legalTermsOverrideEn;
  const zh = privacy ? data?.legalPrivacyOverrideZh : data?.legalTermsOverrideZh;
  const override = i18n.language.startsWith('en') ? en : zh;
  const content = <LegalContent {...props} override={override} />;
  if (override !== '') return content;

  // Only a confirmed empty translation needs the bundled template.
  return (
    <FeatureCopy
      catalog={privacy ? privacyCopy : termsCopy}
      preloadOnLanguageChange={en === '' && zh === ''}
    >
      {content}
    </FeatureCopy>
  );
}

function LegalContent({
  documentKey,
  children,
  config,
  override,
  authoritativeName,
}: LegalProps & { override: string | undefined }) {
  const { t } = useTranslation();
  const { data } = config;
  const copy = documentCopy[documentKey];
  return (
    <article className="page legal-copy nb-stack">
      <PageHeader
        eyebrow={data?.siteName || t('app.name')}
        title={t(copy.title)}
        description={override === '' ? t(copy.intro) : undefined}
      />
      {config.isError && !config.isFetching && (
        <Note
          tone={data ? 'warn' : 'bad'}
          action={<Button onClick={() => void config.refetch()}>{t('common.retry')}</Button>}
        >
          {t(data ? 'user.legal.refreshFailed' : 'user.legal.loadFailed')}
        </Note>
      )}
      {!data && !config.isError && <LoadingState />}
      {override === '' && <Note>{t(copy.notice)}</Note>}
      {authoritativeName && (
        <Note>{t('user.legal.authoritativeNotice', { locale: authoritativeName })}</Note>
      )}
      {override !== undefined && (
        <LegalLayout
          documentKey={documentKey}
          help={documentKey === 'terms' ? (override ? 'published' : 'template') : undefined}
        >
          {override === '' ? children : <LegalSections override={override} />}
        </LegalLayout>
      )}
    </article>
  );
}

export function LegalLayout({
  documentKey,
  children,
  help,
}: DocumentProps & { help?: 'published' | 'template' }) {
  const { t, i18n } = useTranslation();
  const layout = useRef<HTMLDivElement>(null);
  const mobile = useRef<HTMLDivElement>(null);
  const beforeFocus = useRef<{ next: HTMLElement; top: number } | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const [headings, setHeadings] = useState<Heading[]>([]);
  const [directoryOpen, setDirectoryOpen] = useState(false);
  const hint = useRef<HTMLDivElement>(null);
  const [showHelp, setShowHelp] = useState(() => window.location.hash === '#contact');
  useLayoutEffect(() => {
    const element = layout.current;
    if (!element) return;
    const viewport = window.visualViewport;
    const measure = () => {
      // Keep the sticky directory inside the visible page, including CSS zoom.
      const zoom =
        element.currentCSSZoom || parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
      const height = Math.min(window.innerHeight, viewport?.height || Infinity);
      element.style.setProperty('--legal-screen', Math.floor(height / zoom) + 'px');
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(document.documentElement);
    window.addEventListener('resize', measure);
    viewport?.addEventListener('resize', measure);
    return () => {
      window.removeEventListener('resize', measure);
      viewport?.removeEventListener('resize', measure);
      observer?.disconnect();
    };
  }, []);
  useLayoutEffect(() => {
    const nodes = Array.from(body.current?.querySelectorAll<HTMLHeadingElement>('h2, h3') ?? []);
    // New named sections should not renumber previously shared links.
    let ordinal = 0;
    const next = nodes.map((heading) => {
      const id = heading.dataset.legalAnchor ?? `${documentKey}-section-${++ordinal}`;
      const text = heading.textContent ?? '';
      heading.id = id;
      heading.tabIndex = -1;
      // The nested permalink has its own accessible name.
      heading.setAttribute('aria-label', text);
      const anchor = document.createElement('a');
      anchor.href = `#${id}`;
      anchor.className = 'legal-heading-anchor';
      anchor.setAttribute('aria-label', text);
      anchor.textContent = '#';
      heading.append(anchor);
      return { id, text, level: heading.tagName };
    });
    setHeadings((previous) =>
      JSON.stringify(previous) === JSON.stringify(next) ? previous : next,
    );
    return () =>
      nodes.forEach((heading) => heading.querySelector('.legal-heading-anchor')?.remove());
  }, [children, documentKey, i18n.resolvedLanguage]);
  // This is a navigation hint only. A contact heading can move between
  // languages or disappear altogether. Keep existing section links intact.
  const contact =
    help === 'published'
      ? (headings.find(({ text }) => /联系|聯繫|聯絡|\bcontacts?\b/i.test(text)) ??
        headings.find(({ text }) => /申诉|申訴|复核|覆核|\bappeals?\b/i.test(text)))
      : undefined;
  useLayoutEffect(() => {
    const root = layout.current;
    const article = body.current;
    if (!root || !article || (!headings.length && article.querySelector('h2, h3'))) return;
    // Some browsers navigate back to the fragment even after the reader
    // scrolled past it. Keep offsets only for this mounted document.
    const positions = new Map<string, { hash: string; top: number; size: string }>();
    // Namespace this in-memory map across remounts. These local history
    // labels never identify a request or leave the page.
    const scope = Math.random().toString(36);
    let nextEntry = 0;
    const measure = () => `${article.clientWidth}x${article.clientHeight}`;
    let enteredAt = measure();
    const remember = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey ||
        !(event.target instanceof Element)
      )
        return;
      const link = event.target.closest<HTMLAnchorElement>('.legal-toc a, .legal-heading-anchor');
      const hash = window.location.hash;
      if (!link || !hash || link.hash === hash) return;
      const state = window.history.state;
      if (
        state !== null &&
        (typeof state !== 'object' || Object.getPrototypeOf(state) !== Object.prototype)
      )
        return;
      try {
        // Repeated visits to the same section need distinct history entries.
        const key = `${scope}-${++nextEntry}`;
        window.history.replaceState({ ...state, nbLegalEntry: key }, '');
        positions.set(key, {
          hash,
          top: window.scrollY,
          size: enteredAt === measure() ? enteredAt : '',
        });
        if (positions.size > 32) positions.delete(positions.keys().next().value!);
      } catch {
        // Leave the normal link and native history behavior available.
      }
    };
    const followSection = (event?: HashChangeEvent) => {
      const hash = window.location.hash;
      const closingHint = hint.current && hash !== '#contact';
      // A missing contact section adds a note above the directory. Update
      // it before positioning the next heading, including on Back.
      if (event && help && (hash === '#contact' || event.oldURL.endsWith('#contact'))) {
        if (!contact) flushSync(() => setShowHelp(hash === '#contact'));
        else setShowHelp(hash === '#contact');
      }
      enteredAt = measure();
      const section = hash === '#contact' ? contact : headings.find(({ id }) => hash === '#' + id);
      const target = section ? document.getElementById(section.id) : hint.current;
      if (!target || (section && !article.contains(target))) return;
      target.focus({ preventScroll: true });
      const saved = positions.get(window.history.state?.nbLegalEntry);
      // A position measured before a reflow may point into a different section.
      if (event && saved?.hash === hash && saved.size === enteredAt) {
        if (Math.abs(window.scrollY - saved.top) > 1)
          window.scrollTo({ top: saved.top, behavior: 'instant' });
      } else if (!event || saved?.hash === hash || hash === '#contact' || closingHint) {
        // The contact link has no fixed heading ID in published translations.
        target.scrollIntoView?.({ block: 'start' });
      }
    };
    followSection();
    root.addEventListener('click', remember);
    window.addEventListener('hashchange', followSection);
    return () => {
      root.removeEventListener('click', remember);
      window.removeEventListener('hashchange', followSection);
    };
  }, [contact, headings, help, i18n.resolvedLanguage]);
  const links = (
    <ol>
      {headings.map((heading) => (
        <li key={heading.id} className={heading.level === 'H3' ? 'legal-toc__sub' : undefined}>
          <a
            href={`#${heading.id}`}
            onClick={(event) => {
              if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey)
                setDirectoryOpen(false);
            }}
          >
            {heading.text}
          </a>
        </li>
      ))}
    </ol>
  );
  return (
    <>
      {showHelp && help && !contact ? (
        <div ref={hint} tabIndex={-1}>
          <Note>
            {help === 'template' ? t('user.legal.helpTemplate') : t('user.legal.helpSearch')}
          </Note>
        </div>
      ) : null}
      <div
        className="legal-layout"
        ref={layout}
        onBlur={(event) => {
          // Keyboard focus can scroll the document even when the directory
          // is already pinned. Preserve only the outer scroll position.
          const next = event.relatedTarget;
          const menu = mobile.current;
          beforeFocus.current =
            menu &&
            next instanceof HTMLElement &&
            menu.contains(next) &&
            Math.abs(menu.getBoundingClientRect().top) < 1
              ? { next, top: window.scrollY }
              : null;
        }}
        onFocus={(event) => {
          const previous = beforeFocus.current;
          beforeFocus.current = null;
          if (previous?.next === event.target && previous.top !== window.scrollY) {
            window.scrollTo({ top: previous.top, behavior: 'instant' });
          }
        }}
      >
        {headings.length > 0 && (
          <>
            <nav className="legal-toc legal-toc--desktop" aria-label={t('user.legal.contents')}>
              <h2>{t('user.legal.contents')}</h2>
              {links}
            </nav>
            <div className="legal-toc legal-toc--mobile" ref={mobile}>
              <Fold
                title={t('user.legal.contents')}
                open={directoryOpen}
                onOpenChange={setDirectoryOpen}
              >
                <nav aria-label={t('user.legal.contents')}>{links}</nav>
              </Fold>
            </div>
          </>
        )}
        <div className="legal-layout__body" ref={body}>
          {children}
        </div>
      </div>
    </>
  );
}
