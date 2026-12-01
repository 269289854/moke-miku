export const BACK_TO_TOP_THRESHOLD = 400;
export const APP_SCROLL_TOP_EVENT = 'moke:scroll-top';

export interface BrowseScope {
  serverUrl: string;
  offlineMode: boolean;
  userId?: string | number | null;
}

export function buildBrowseScopeKey(scope: BrowseScope): string {
  return `${scope.serverUrl || ''}|${scope.offlineMode ? '1' : '0'}|${scope.userId ?? ''}`;
}

export function isBrowseScopeMatch(
  snapshotScopeKey: string | undefined,
  currentScopeKey: string,
): boolean {
  return Boolean(snapshotScopeKey) && snapshotScopeKey === currentScopeKey;
}

export function shouldShowBackToTop(
  scrollTop: number,
  threshold = BACK_TO_TOP_THRESHOLD,
): boolean {
  return Number.isFinite(scrollTop) && scrollTop > Math.max(0, threshold);
}

export function prefersReducedScrollMotion(): boolean {
  if (typeof document !== 'undefined' && document.documentElement?.dataset?.eink === 'true') {
    return true;
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-reduced-motion: reduce), (update: slow), (max-color: 1)').matches;
  }
  return false;
}

export function resolveScrollBehavior(reducedMotion: boolean): ScrollBehavior {
  return reducedMotion ? 'auto' : 'smooth';
}

export function scrollElementToTop(
  element: HTMLElement | null,
  reducedMotion = prefersReducedScrollMotion(),
): void {
  const behavior = resolveScrollBehavior(reducedMotion);
  if (element && element.scrollTop > 0) {
    element.scrollTo({ top: 0, behavior });
  }
  if (typeof window !== 'undefined') {
    const docScrollTop = typeof document !== 'undefined' ? (document.scrollingElement?.scrollTop ?? 0) : 0;
    if (window.scrollY > 0 || docScrollTop > 0) {
      window.scrollTo({ top: 0, behavior });
    }
  }
}

export function dispatchScrollTopEvent(pathname: string): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(APP_SCROLL_TOP_EVENT, {
    detail: { pathname },
  }));
}

export function subscribeScrollTopEvent(pathname: string, callback: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<{ pathname?: string }>).detail;
    if (detail?.pathname === pathname) {
      callback();
    }
  };
  window.addEventListener(APP_SCROLL_TOP_EVENT, handler);
  return () => {
    window.removeEventListener(APP_SCROLL_TOP_EVENT, handler);
  };
}
