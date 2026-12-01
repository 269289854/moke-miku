'use client';

import { useEffect, useState, type RefObject } from 'react';
import { ArrowUp } from 'lucide-react';
import {
  BACK_TO_TOP_THRESHOLD,
  scrollElementToTop,
  shouldShowBackToTop,
} from '@/lib/browse-scroll';
import { cn } from '@/lib/utils';

interface BackToTopButtonProps {
  scrollContainerRef: RefObject<HTMLElement | null>;
  threshold?: number;
  elevated?: boolean;
  scrollKey?: string | number;
  className?: string;
}

export function BackToTopButton({
  scrollContainerRef,
  threshold = BACK_TO_TOP_THRESHOLD,
  elevated = false,
  scrollKey,
  className,
}: BackToTopButtonProps) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const element = scrollContainerRef.current;

    const updateVisibility = () => {
      const elementTop = element ? element.scrollTop : 0;
      const docTop = typeof document !== 'undefined'
        ? (window.scrollY || document.scrollingElement?.scrollTop || 0)
        : 0;
      setVisible(shouldShowBackToTop(Math.max(elementTop, docTop), threshold));
    };

    updateVisibility();
    // Re-check on next animation frame in case scrollTop is restored asynchronously on mount.
    const rafId = window.requestAnimationFrame(updateVisibility);

    element?.addEventListener('scroll', updateVisibility, { passive: true });
    window.addEventListener('scroll', updateVisibility, { passive: true });
    return () => {
      window.cancelAnimationFrame(rafId);
      element?.removeEventListener('scroll', updateVisibility);
      window.removeEventListener('scroll', updateVisibility);
    };
  }, [scrollContainerRef, scrollKey, threshold]);

  return (
    <button
      type="button"
      aria-label="回到顶部"
      title="回到顶部"
      tabIndex={visible ? 0 : -1}
      aria-hidden={!visible}
      onClick={() => scrollElementToTop(scrollContainerRef.current)}
      className={cn(
        'fixed right-4 z-30 flex h-11 w-11 items-center justify-center rounded-full border border-amber-950/15 bg-white/90 text-foreground shadow-[0_12px_30px_-14px_rgba(74,57,35,0.65)] backdrop-blur-md transition-all duration-200 hover:bg-white active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 dark:border-border dark:bg-card/90 dark:hover:bg-card eink:!border-black eink:!bg-white eink:!text-black eink:!shadow-none eink:!transition-none lg:right-6',
        elevated
          ? 'bottom-[calc(8.5rem+env(safe-area-inset-bottom,0px))] lg:bottom-20'
          : 'bottom-[calc(4.5rem+env(safe-area-inset-bottom,0px))] lg:bottom-6',
        visible ? 'translate-y-0 opacity-100' : 'pointer-events-none translate-y-3 opacity-0',
        className,
      )}
    >
      <ArrowUp className="h-5 w-5" />
    </button>
  );
}
