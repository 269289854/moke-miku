'use client';

import Link from 'next/link';
import { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useRouter } from 'next/navigation';
import { Search, ArrowLeft, Loader2 } from 'lucide-react';
import { useServerStore } from '@/lib/store/server';
import { DesktopLayout } from '@/components/layout/DesktopLayout';
import { getErrorMessage, invalidateBookReadCaches, invalidateLibraryReadCaches, MokeApiError, readApiJson, request, requestCachedJson } from '@/lib/api';
import { cn, resolveServerAssetUrl } from '@/lib/utils';
import { AuthImage } from '@/components/ui/AuthImage';
import { BookTable, type BookRow, type SortState } from '@/components/book/BookTable';
import { buildNetworkBookHref, pollNetworkSearch, type NetworkSearchStatusResponse } from '@/lib/network-book-core';
import { pollNetworkSaveForBook, saveNetworkBook } from '@/lib/network-books';
import { ViewModeToggle, type ViewMode } from '@/components/book/ViewModeToggle';
import { BatchActionBar, type BatchAction } from '@/components/book/BatchActionBar';
import { BookContextMenu, type ContextMenuItem } from '@/components/book/BookContextMenu';
import { Select } from '@/components/ui/Select';
import { useViewPrefsStore } from '@/lib/store/view-prefs';
import { beginOfflineDownload, endOfflineDownload } from '@/lib/offline-download';
import { startManagedOfflineBookDownload } from '@/lib/managed-offline-download';
import { listOfflineBooks } from '@/lib/offline-books';
import { buildOfflineLibrary } from '@/lib/offline-library';
import { useLongPressRegistry } from '@/lib/long-press';
import { useToast } from '@/lib/toast';
import { BookOpen, Check, Download, ListChecks, X } from 'lucide-react';
import { BookCoverFallback } from '@/components/book/BookCoverFallback';
import { BackToTopButton } from '@/components/ui/BackToTopButton';
import { FilterPinButton } from '@/components/ui/FilterPinButton';
import { buildBrowseScopeKey, scrollElementToTop, subscribeScrollTopEvent } from '@/lib/browse-scroll';
import { useBrowseStateStore, type LibraryBrowseSnapshot } from '@/lib/store/browse-state';
import { readMokeCacheState } from '@/lib/moke-cache';
import { notifyStaleContent } from '@/lib/stale-notice';

import {
  buildLibraryRequestParams,
  hasMoreLibraryBooks,
  isLibraryScrollNearEnd,
  isScrollableLibraryElement,
  LIBRARY_BATCH_SIZE,
  mergeUniqueLibraryBooks,
  sortLibraryBooksById,
  type LibraryBrowseMode,
  type LibrarySortOrder,
} from '@/lib/library-browse';

interface BookItem {
  id: string | number;
  title: string;
  authors?: Array<{ name: string }>;
  author?: string;
  img?: string;
  thumb?: string;
  publisher?: string;
  pubdate?: string;
  files?: Array<{ format: string; size?: number }>;
  timestamp?: number;
  state?: { wants?: boolean | number };
}

interface NavTag {
  name: string;
  count: number;
}

interface NavGroup {
  legend: string;
  tags?: NavTag[];
}

interface NetworkSource {
  id: number;
  name: string;
  group?: string;
}

interface NetworkCategory {
  name: string;
  url: string;
}

interface NetworkBook {
  title?: string;
  name?: string;
  author?: string;
  authors?: string | Array<{ name: string }>;
  book_url: string;
  cover_url?: string;
  img?: string;
  thumb?: string;
  /** 书籍来源的书源 id（搜索时按源分组，需要在扁平化时保留）。 */
  source_id?: number;
  source_name?: string;
}

const TAG_DROPDOWN_LIMIT = 12;
const MORE_TAGS_VALUE = '__moke_more_tags__';

export default function LibraryPage() {
  const { serverUrl, offlineMode, user } = useServerStore();
  const router = useRouter();
  const isTauriApp = process.env.NEXT_PUBLIC_APP_PLATFORM === 'tauri';
  const scopeKey = buildBrowseScopeKey({
    serverUrl,
    offlineMode,
    userId: user?.id ?? user?.username ?? null,
  });

  // Shared
  const viewMode = useViewPrefsStore((s) => s.libraryViewMode);
  const setViewMode = useViewPrefsStore((s) => s.setLibraryViewMode);
  const libraryBrowseMode = useViewPrefsStore((s) => s.libraryBrowseMode);
  const setLibraryBrowseMode = useViewPrefsStore((s) => s.setLibraryBrowseMode);
  const librarySortOrder = useViewPrefsStore((s) => s.librarySortOrder);
  const setLibrarySortOrder = useViewPrefsStore((s) => s.setLibrarySortOrder);
  const filterBarPinned = useViewPrefsStore((s) => s.filterBarPinned);
  const setFilterBarPinned = useViewPrefsStore((s) => s.setFilterBarPinned);

  const [initialSnapshot] = useState(() =>
    useBrowseStateStore
      .getState()
      .getScopedLibrary<BookItem, NetworkSource, NetworkCategory, NetworkBook>(scopeKey),
  );
  const initialTab: 'local' | 'online' = offlineMode
    ? 'local'
    : (initialSnapshot?.activeTab ?? 'local');
  const initialFormat = initialSnapshot?.selectedFormat ?? '全部';
  const initialTag = initialSnapshot?.selectedTag ?? '全部';
  const initialPage = initialSnapshot?.currentPage ?? 1;
  const initialLocalFilterKey = JSON.stringify([
    serverUrl,
    offlineMode,
    initialFormat,
    initialTag,
    librarySortOrder,
    libraryBrowseMode,
  ]);
  const initialLocalQueryKey = `${initialLocalFilterKey}|${libraryBrowseMode === 'paged' ? initialPage : 0}`;
  const hasRestoredLocal = Boolean(
    initialSnapshot
    && initialSnapshot.localQueryKey === initialLocalQueryKey
    && (initialSnapshot.books.length > 0 || initialSnapshot.total === 0),
  );

  const [activeTab, setActiveTab] = useState<'local' | 'online'>(initialTab);
  const [searchQ, setSearchQ] = useState(initialSnapshot?.searchQ ?? '');
  const toast = useToast((s) => s.show);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchMode, setBatchMode] = useState(false);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; bookId: string } | null>(null);
  const [networkContextMenu, setNetworkContextMenu] = useState<{ x: number; y: number; book: NetworkBook } | null>(null);
  const lastSelectedIdRef = useRef<string | null>(null);
  const { makeHandlers: makeLongPressHandlers } = useLongPressRegistry();

  const networkSaveAbortRef = useRef<Set<AbortController>>(new Set());
  const [networkSavingKeys, setNetworkSavingKeys] = useState<Set<string>>(new Set());

  useEffect(() => {
    const abortControllers = networkSaveAbortRef.current;
    return () => {
      for (const controller of abortControllers) controller.abort();
      abortControllers.clear();
    };
  }, []);

  // Clear selection when tab switches or server changes
  useEffect(() => {
    setSelectedIds(new Set());
    setBatchMode(false);
    setContextMenu(null);
    setNetworkContextMenu(null);
    lastSelectedIdRef.current = null;
  }, [activeTab, serverUrl]);

  // Local tab state
  const [books, setBooks] = useState<BookItem[]>(hasRestoredLocal ? initialSnapshot!.books : []);
  const [localLoading, setLocalLoading] = useState(!hasRestoredLocal);
  const [selectedFormat, setSelectedFormat] = useState(initialFormat);
  const [selectedTag, setSelectedTag] = useState(initialTag);
  const [tagOptions, setTagOptions] = useState<string[]>(
    initialSnapshot?.tagOptions?.length ? initialSnapshot.tagOptions : ['全部'],
  );
  const [currentPage, setCurrentPage] = useState(initialPage);
  const [total, setTotal] = useState(hasRestoredLocal ? initialSnapshot!.total : 0);
  const [nextOffset, setNextOffset] = useState(hasRestoredLocal ? initialSnapshot!.nextOffset : 0);
  const [hasMore, setHasMore] = useState(hasRestoredLocal ? initialSnapshot!.hasMore : false);
  const [localAppending, setLocalAppending] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const localScrollRef = useRef<HTMLDivElement>(null);
  const onlineScrollRef = useRef<HTMLDivElement>(null);
  const loadMoreSentinelRef = useRef<HTMLDivElement>(null);
  const localRequestAbortRef = useRef<AbortController | null>(null);
  const localRequestInFlightRef = useRef(false);
  const lastLocalQueryKeyRef = useRef<string | null>(hasRestoredLocal ? initialLocalFilterKey : null);
  const loadedLocalQueryKeyRef = useRef<string | null>(hasRestoredLocal ? initialLocalQueryKey : null);
  const localScrollTopRef = useRef(initialSnapshot?.localScrollTop ?? 0);
  const onlineScrollTopRef = useRef(initialSnapshot?.onlineScrollTop ?? 0);
  const pendingLocalRestoreRef = useRef<number | null>(
    hasRestoredLocal && (initialSnapshot?.localScrollTop ?? 0) > 0 ? initialSnapshot!.localScrollTop : null,
  );
  const pendingOnlineRestoreRef = useRef<number | null>(
    (initialSnapshot?.onlineScrollTop ?? 0) > 0 ? initialSnapshot!.onlineScrollTop : null,
  );
  const restoringLocalScrollRef = useRef(false);
  const loadedTagsScopeRef = useRef<string | null>(
    initialSnapshot && initialSnapshot.tagOptions.length > 1 ? scopeKey : null,
  );
  const prevScopeKeyRef = useRef(scopeKey);
  const pageSize = LIBRARY_BATCH_SIZE;

  // Online tab state
  const [networkSources, setNetworkSources] = useState<NetworkSource[]>(initialSnapshot?.networkSources ?? []);
  const [networkSourcesLoading, setNetworkSourcesLoading] = useState(false);
  const [selectedSourceId, setSelectedSourceId] = useState<number | null>(initialSnapshot?.selectedSourceId ?? null);
  const [categories, setCategories] = useState<NetworkCategory[]>(initialSnapshot?.categories ?? []);
  const [categoriesLoading, setCategoriesLoading] = useState(false);
  const [selectedCategoryUrl, setSelectedCategoryUrl] = useState<string | null>(initialSnapshot?.selectedCategoryUrl ?? null);
  const [networkBooks, setNetworkBooks] = useState<NetworkBook[]>(initialSnapshot?.networkBooks ?? []);
  const [networkBooksLoading, setNetworkBooksLoading] = useState(false);
  const [networkPage, setNetworkPage] = useState(initialSnapshot?.networkPage ?? 1);
  const [networkSearchQ, setNetworkSearchQ] = useState(initialSnapshot?.networkSearchQ ?? '');
  const [networkSearchMode, setNetworkSearchMode] = useState(initialSnapshot?.networkSearchMode ?? false);
  const [networkSearchResults, setNetworkSearchResults] = useState<NetworkBook[]>(initialSnapshot?.networkSearchResults ?? []);
  const [networkSearchLoading, setNetworkSearchLoading] = useState(false);
  const prevSelectedSourceIdRef = useRef<number | null>(initialSnapshot?.selectedSourceId ?? null);
  const prevNetworkExploreKeyRef = useRef<string | null>(
    initialSnapshot?.selectedSourceId != null && initialSnapshot?.selectedCategoryUrl
      ? `${initialSnapshot.selectedSourceId}|${initialSnapshot.selectedCategoryUrl}|${initialSnapshot.networkPage}`
      : null,
  );

  // 请求序号：每个数据请求在发起时取号，回写 setState 前校验仍是当前最新，
  // 慢的旧请求即使后返回也不会覆盖新结果（翻页/切 tab/连搜/详情跳转的竞态保护）。
  const booksSeqRef = useRef(0);
  const categoriesSeqRef = useRef(0);
  const networkBooksSeqRef = useRef(0);
  const networkSearchSeqRef = useRef(0);
  // 在途网络搜索的控制句柄：新搜索/卸载时 abort，防止并行轮询与卸载后后台空转。
  const networkSearchControllerRef = useRef<AbortController | null>(null);

  // 卸载时终止在途的网络搜索轮询，避免离开页面后仍在后台每 1s 打 status。
  useEffect(() => {
    return () => {
      networkSearchControllerRef.current?.abort();
      networkSearchControllerRef.current = null;
    };
  }, []);

  // ── Local tab effects ────────────────────────────────────────────────────────
  const loadBooks = useCallback(async (offset: number, append: boolean) => {
    if (localRequestInFlightRef.current) return;
    const seq = ++booksSeqRef.current;
    const controller = new AbortController();
    localRequestAbortRef.current = controller;
    localRequestInFlightRef.current = true;
    setLoadMoreError(null);
    if (append) setLocalAppending(true);
    else setLocalLoading(true);
    try {
      if (offlineMode) {
        const records = await listOfflineBooks(serverUrl || undefined);
        const localBooks: BookItem[] = buildOfflineLibrary(records);
        const filtered = selectedFormat === '全部'
          ? localBooks
          : localBooks.filter((book) => book.files?.[0]?.format.toLowerCase() === selectedFormat.toLowerCase());
        const sorted = sortLibraryBooksById(filtered, librarySortOrder);
        const batch = sorted.slice(offset, offset + pageSize);
        if (seq !== booksSeqRef.current) return;
        setBooks((current) => append ? mergeUniqueLibraryBooks(current, batch) : batch);
        setTotal(sorted.length);
        setNextOffset(offset + batch.length);
        setHasMore(hasMoreLibraryBooks(offset, batch.length, sorted.length));
        return;
      }
      const params = buildLibraryRequestParams({
        offset,
        order: librarySortOrder,
        format: selectedFormat,
        tag: selectedTag,
      });
      const applyBooksResponse = async (response: Response, isAppend: boolean, baseOffset: number) => {
        const data = await readApiJson<{ err?: string; msg?: string; books?: BookItem[]; items?: BookItem[]; total?: number }>(
          response,
          '书库列表解析失败。',
          ['ok', 'user.need_login'],
        );
        if (controller.signal.aborted || seq !== booksSeqRef.current) return;
        if (data.err === 'user.need_login') { router.push('/login'); return; }
        const incoming = data.books || data.items || [];
        const responseTotal = data.total || 0;
        setBooks((current) => isAppend ? mergeUniqueLibraryBooks(current, incoming) : incoming);
        setTotal(responseTotal);
        setNextOffset(baseOffset + incoming.length);
        setHasMore(hasMoreLibraryBooks(baseOffset, incoming.length, responseTotal));
      };

      const extra = (!append && offset === 0)
        ? {
            onBackgroundUpdate: async (bgRes: Response) => {
              if (controller.signal.aborted || seq !== booksSeqRef.current) return;
              try {
                await applyBooksResponse(bgRes, false, 0);
              } catch (error) {
                console.warn('书库后台刷新失败:', error);
              }
            },
          }
        : undefined;

      const res = await requestCachedJson(
        serverUrl + '/api/library?' + params.toString(),
        { credentials: 'include', signal: controller.signal },
        5 * 60 * 1000,
        undefined,
        extra,
      );
      if (controller.signal.aborted || seq !== booksSeqRef.current) return;
      if (readMokeCacheState(res) === 'stale') {
        notifyStaleContent((msg) => toast(msg));
      }
      await applyBooksResponse(res, append, offset);
    } catch (error) {
      if (seq !== booksSeqRef.current) return;
      if (controller.signal.aborted || /abort|cancel/i.test(error instanceof Error ? error.message : String(error))) return;
      const message = getErrorMessage(error, append ? '继续加载失败，请重试。' : '书库加载失败，请检查服务器连接。');
      if (append) {
        setLoadMoreError(message);
      } else {
        setBooks([]);
        setTotal(0);
        setNextOffset(0);
        setHasMore(false);
        toast(message);
      }
    } finally {
      if (localRequestAbortRef.current === controller) {
        localRequestAbortRef.current = null;
        localRequestInFlightRef.current = false;
      }
      if (seq === booksSeqRef.current) {
        setLocalLoading(false);
        setLocalAppending(false);
      }
    }
  }, [librarySortOrder, offlineMode, pageSize, router, selectedFormat, selectedTag, serverUrl, toast]);

  const localFilterKey = JSON.stringify([
    serverUrl,
    offlineMode,
    selectedFormat,
    selectedTag,
    librarySortOrder,
    libraryBrowseMode,
  ]);
  const localQueryKey = `${localFilterKey}|${libraryBrowseMode === 'paged' ? currentPage : 0}`;

  // 切换服务器 / 账号 / 离线模式时重置已保留的浏览游标与在线书源缓存
  useEffect(() => {
    if (prevScopeKeyRef.current === scopeKey) return;
    prevScopeKeyRef.current = scopeKey;
    loadedLocalQueryKeyRef.current = null;
    lastLocalQueryKeyRef.current = null;
    localScrollTopRef.current = 0;
    onlineScrollTopRef.current = 0;
    pendingLocalRestoreRef.current = null;
    pendingOnlineRestoreRef.current = null;
    loadedTagsScopeRef.current = null;
    prevSelectedSourceIdRef.current = null;
    prevNetworkExploreKeyRef.current = null;
    setNetworkSources([]);
    setSelectedSourceId(null);
    setCategories([]);
    setSelectedCategoryUrl(null);
    setNetworkBooks([]);
    setNetworkPage(1);
    setNetworkSearchMode(false);
    setNetworkSearchResults([]);
  }, [scopeKey]);

  // Tab 间切换时自动安排恢复该 Tab 的上次滚动位置
  const prevActiveTabRef = useRef(activeTab);
  useEffect(() => {
    if (prevActiveTabRef.current === activeTab) return;
    prevActiveTabRef.current = activeTab;
    if (activeTab === 'local') {
      if (localScrollTopRef.current > 0) pendingLocalRestoreRef.current = localScrollTopRef.current;
    } else if (onlineScrollTopRef.current > 0) {
      pendingOnlineRestoreRef.current = onlineScrollTopRef.current;
    }
  }, [activeTab]);

  useEffect(() => {
    if (activeTab !== 'local') return;
    const filterChanged = lastLocalQueryKeyRef.current !== localFilterKey;
    lastLocalQueryKeyRef.current = localFilterKey;
    if (filterChanged && currentPage !== 1) {
      loadedLocalQueryKeyRef.current = null;
      setCurrentPage(1);
      return;
    }

    if (loadedLocalQueryKeyRef.current === localQueryKey) {
      setLocalLoading(false);
      return;
    }

    booksSeqRef.current += 1;
    localRequestAbortRef.current?.abort();
    localRequestAbortRef.current = null;
    localRequestInFlightRef.current = false;
    loadedLocalQueryKeyRef.current = localQueryKey;
    localScrollTopRef.current = 0;
    pendingLocalRestoreRef.current = null;
    setBooks([]);
    setTotal(0);
    setNextOffset(0);
    setHasMore(false);
    setLoadMoreError(null);
    setSelectedIds(new Set());
    setBatchMode(false);
    lastSelectedIdRef.current = null;
    localScrollRef.current?.scrollTo({ top: 0 });
    window.scrollTo({ top: 0 });
    const offset = libraryBrowseMode === 'paged' ? (currentPage - 1) * pageSize : 0;
    void loadBooks(offset, false);

    return () => {
      const wasInFlight = localRequestInFlightRef.current;
      booksSeqRef.current += 1;
      localRequestAbortRef.current?.abort();
      localRequestAbortRef.current = null;
      localRequestInFlightRef.current = false;
      if (wasInFlight) {
        loadedLocalQueryKeyRef.current = null;
      }
    };
  }, [activeTab, currentPage, libraryBrowseMode, loadBooks, localFilterKey, localQueryKey, pageSize]);

  // 实时记录滚动容器位置（本地 / 在线）
  useEffect(() => {
    if (activeTab === 'local') {
      const el = localScrollRef.current;
      if (!el) return;
      const onScroll = () => {
        if (restoringLocalScrollRef.current) return;
        if (pendingLocalRestoreRef.current !== null && el.scrollTop === 0) return;
        localScrollTopRef.current = el.scrollTop;
      };
      el.addEventListener('scroll', onScroll, { passive: true });
      return () => el.removeEventListener('scroll', onScroll);
    }

    const el = onlineScrollRef.current;
    if (!el) return;
    const onScroll = () => {
      if (pendingOnlineRestoreRef.current !== null && el.scrollTop === 0) return;
      onlineScrollTopRef.current = el.scrollTop;
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [activeTab, networkSearchMode]);

  // 恢复本地书库滚动位置（在内容渲染后、连续滚动监听前尽量先对齐）
  useLayoutEffect(() => {
    if (activeTab !== 'local' || localLoading) return;
    const targetTop = pendingLocalRestoreRef.current;
    if (targetTop === null) return;
    const el = localScrollRef.current;
    pendingLocalRestoreRef.current = null;
    if (!el || targetTop <= 0) return;

    restoringLocalScrollRef.current = true;
    el.scrollTop = targetTop;
    localScrollTopRef.current = targetTop;
    let raf2 = 0;
    const raf1 = window.requestAnimationFrame(() => {
      if (localScrollRef.current) {
        localScrollRef.current.scrollTop = targetTop;
      }
      raf2 = window.requestAnimationFrame(() => {
        restoringLocalScrollRef.current = false;
      });
    });
    return () => {
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(raf2);
      restoringLocalScrollRef.current = false;
    };
  }, [activeTab, localLoading, books.length, viewMode]);

  // 恢复在线书库滚动位置
  useLayoutEffect(() => {
    if (activeTab !== 'online' || networkBooksLoading || networkSearchLoading) return;
    const targetTop = pendingOnlineRestoreRef.current;
    if (targetTop === null) return;
    const el = onlineScrollRef.current;
    pendingOnlineRestoreRef.current = null;
    if (!el || targetTop <= 0) return;

    el.scrollTop = targetTop;
    onlineScrollTopRef.current = targetTop;
    const raf = window.requestAnimationFrame(() => {
      if (onlineScrollRef.current) {
        onlineScrollRef.current.scrollTop = targetTop;
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [activeTab, networkBooksLoading, networkSearchLoading, networkBooks.length, networkSearchResults.length, networkSearchMode, viewMode]);

  // 再次点击当前激活的「书库」Tab 时回到顶部
  useEffect(() => {
    return subscribeScrollTopEvent('/library', () => {
      scrollElementToTop(activeTab === 'local' ? localScrollRef.current : onlineScrollRef.current);
    });
  }, [activeTab]);

  useEffect(() => {
    if (
      activeTab !== 'local'
      || libraryBrowseMode !== 'continuous'
      || localLoading
      || localAppending
      || loadMoreError
      || !hasMore
    ) return;
    const root = localScrollRef.current;
    const target = loadMoreSentinelRef.current;
    if (!root || !target) return;
    const useElementScroll = isScrollableLibraryElement(root);
    const scrollTarget: HTMLDivElement | Window = useElementScroll ? root : window;
    const getScrollMetrics = () => {
      if (useElementScroll) return root;
      const scrollingElement = document.scrollingElement ?? document.documentElement;
      return {
        scrollHeight: scrollingElement.scrollHeight,
        scrollTop: window.scrollY || scrollingElement.scrollTop,
        clientHeight: window.innerHeight,
      };
    };
    let previousScrollTop = getScrollMetrics().scrollTop;
    let scrolledDown = false;
    let requested = false;

    const maybeLoadNextBatch = () => {
      if (
        requested
        || !scrolledDown
        || !isLibraryScrollNearEnd(getScrollMetrics(), 320)
      ) return;
      requested = true;
      void loadBooks(nextOffset, true);
    };

    const handleScroll = () => {
      if (restoringLocalScrollRef.current) {
        previousScrollTop = getScrollMetrics().scrollTop;
        return;
      }
      const nextScrollTop = getScrollMetrics().scrollTop;
      if (nextScrollTop > previousScrollTop) scrolledDown = true;
      previousScrollTop = nextScrollTop;
      maybeLoadNextBatch();
    };

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) maybeLoadNextBatch();
      },
      { root: useElementScroll ? root : null, rootMargin: '0px 0px 320px 0px', threshold: 0.01 },
    );
    scrollTarget.addEventListener('scroll', handleScroll, { passive: true });
    observer.observe(target);
    return () => {
      scrollTarget.removeEventListener('scroll', handleScroll);
      observer.disconnect();
    };
  }, [activeTab, hasMore, libraryBrowseMode, loadBooks, loadMoreError, localAppending, localLoading, nextOffset]);

  useEffect(() => {
    if (!serverUrl) return;
    if (loadedTagsScopeRef.current === scopeKey && tagOptions.length > 1) return;
    loadedTagsScopeRef.current = scopeKey;
    loadTags();
  }, [serverUrl, offlineMode, scopeKey]);

  const loadTags = async () => {
    if (offlineMode) {
      setTagOptions(['全部']);
      return;
    }
    try {
      const res = await request(`${serverUrl}/api/book/nav`, { credentials: 'include' });
      const data = await res.json();
      if (data.err === 'user.need_login') { router.push('/login'); return; }
      const groups = Array.isArray(data.navs) ? (data.navs as NavGroup[]) : [];
      const tags = groups.flatMap((g) => g.tags ?? []).map((t) => t.name).filter(Boolean);
      setTagOptions(['全部', ...Array.from(new Set(tags))]);
    } catch {
      setTagOptions(['全部']);
    }
  };

  // ── Online tab effects ───────────────────────────────────────────────────────
  useEffect(() => {
    if (!offlineMode && activeTab === 'online' && networkSources.length === 0) loadNetworkSources();
  }, [activeTab, offlineMode, serverUrl]);

  useEffect(() => {
    if (offlineMode && activeTab !== 'local') setActiveTab('local');
  }, [activeTab, offlineMode]);

  useEffect(() => {
    if (selectedSourceId === prevSelectedSourceIdRef.current) return;
    prevSelectedSourceIdRef.current = selectedSourceId;
    if (selectedSourceId !== null) {
      setSelectedCategoryUrl(null);
      setCategories([]);
      setNetworkBooks([]);
      prevNetworkExploreKeyRef.current = null;
      onlineScrollTopRef.current = 0;
      pendingOnlineRestoreRef.current = null;
      loadCategories(selectedSourceId);
    }
  }, [selectedSourceId]);

  useEffect(() => {
    if (!selectedCategoryUrl || selectedSourceId === null) return;
    const exploreKey = `${selectedSourceId}|${selectedCategoryUrl}|${networkPage}`;
    if (prevNetworkExploreKeyRef.current === exploreKey) return;
    prevNetworkExploreKeyRef.current = exploreKey;
    setNetworkBooks([]);
    onlineScrollTopRef.current = 0;
    pendingOnlineRestoreRef.current = null;
    onlineScrollRef.current?.scrollTo({ top: 0 });
    loadNetworkBooks(selectedCategoryUrl, networkPage);
  }, [selectedCategoryUrl, selectedSourceId, networkPage]);

  const loadNetworkSources = async () => {
    setNetworkSourcesLoading(true);
    try {
      const res = await request(`${serverUrl}/api/network/sources`, { credentials: 'include' });
      const data = await readApiJson<{ err?: string; msg?: string; items?: NetworkSource[] }>(res, '网络书源解析失败。');
      setNetworkSources(data.items || []);
    } catch (error) {
      setNetworkSources([]);
      toast(getErrorMessage(error, '网络书源加载失败。'));
    } finally { setNetworkSourcesLoading(false); }
  };

  const loadCategories = async (sourceId: number) => {
    const seq = ++categoriesSeqRef.current;
    setCategoriesLoading(true);
    try {
      const res = await request(`${serverUrl}/api/network/categories?source_id=${sourceId}`, { credentials: 'include' });
      const data = await readApiJson<{ err?: string; msg?: string; items?: NetworkCategory[] }>(res, '分类解析失败。');
      if (seq !== categoriesSeqRef.current) return;
      setCategories(data.items || []);
    } catch (error) {
      if (seq !== categoriesSeqRef.current) return;
      setCategories([]);
      toast(getErrorMessage(error, '分类加载失败。'));
    } finally { if (seq === categoriesSeqRef.current) setCategoriesLoading(false); }
  };

  const loadNetworkBooks = async (categoryUrl: string, page: number) => {
    if (!selectedSourceId) return;
    const seq = ++networkBooksSeqRef.current;
    setNetworkBooksLoading(true);
    try {
      const params = new URLSearchParams({ source_id: String(selectedSourceId), url: categoryUrl, page: String(page) });
      const res = await request(`${serverUrl}/api/network/explore?${params.toString()}`, { credentials: 'include' });
      const data = await readApiJson<{ err?: string; msg?: string; books?: NetworkBook[] }>(res, '网络书籍解析失败。');
      if (seq !== networkBooksSeqRef.current) return;
      setNetworkBooks((data.books || []).map((b) => ({ ...b, source_id: selectedSourceId })));
    } catch (error) {
      if (seq !== networkBooksSeqRef.current) return;
      setNetworkBooks([]);
      toast(getErrorMessage(error, '网络书籍加载失败。'));
    } finally { if (seq === networkBooksSeqRef.current) setNetworkBooksLoading(false); }
  };

  // ── Network search ───────────────────────────────────────────────────────────
  const doNetworkSearch = useCallback(async (q: string) => {
    if (!q.trim() || !serverUrl) return;
    // 发起新搜索时终止上一路在途轮询，避免两条并行循环互相覆盖结果/loading 状态。
    networkSearchControllerRef.current?.abort();
    const controller = new AbortController();
    networkSearchControllerRef.current = controller;
    const seq = ++networkSearchSeqRef.current;
    setNetworkSearchMode(true);
    setNetworkSearchLoading(true);
    setNetworkSearchResults([]);
    try {
      const params = new URLSearchParams({ key: q.trim() });
      const initRes = await request(`${serverUrl}/api/network/search?${params.toString()}`, { credentials: 'include', signal: controller.signal });
      const initData = await readApiJson<{ err?: string; msg?: string; task_id?: string | number }>(initRes, '网络搜索任务解析失败。');
      const taskId = initData.task_id;
      if (taskId == null) throw new Error('网络搜索任务创建失败。');
      // 轮询在 abort（新搜索 / 卸载）时提前返回 null，不再继续打 status。
      await pollNetworkSearch({
        fetchStatus: async () => {
          const pollRes = await request(`${serverUrl}/api/network/search/status?task_id=${taskId}`, { credentials: 'include', signal: controller.signal });
          return readApiJson<NetworkSearchStatusResponse>(pollRes, '网络搜索结果解析失败。');
        },
        signal: controller.signal,
        intervalMs: 1000,
        maxAttempts: 60,
        onPartial: (books) => {
          if (seq !== networkSearchSeqRef.current) return;
          setNetworkSearchResults(books);
        },
      });
    } catch (error) {
      // 已取消（新搜索接管或组件卸载）时静默退出，不弹错误、不回写状态。
      if (controller.signal.aborted) return;
      if (seq !== networkSearchSeqRef.current) return;
      toast(getErrorMessage(error, '网络搜索失败。'));
    } finally {
      // 仅当仍是当前最新的一路时才收尾，避免旧的先结束时提前把 loading 置 false。
      if (seq === networkSearchSeqRef.current && networkSearchControllerRef.current === controller) {
        networkSearchControllerRef.current = null;
        setNetworkSearchLoading(false);
      }
    }
  }, [serverUrl]);

  // 返回浏览 / 切走在线 tab 时终止在途网络搜索轮询。
  const cancelNetworkSearch = useCallback(() => {
    networkSearchControllerRef.current?.abort();
    networkSearchControllerRef.current = null;
    networkSearchSeqRef.current++;
    setNetworkSearchLoading(false);
  }, []);

  useEffect(() => {
    if (activeTab !== 'online') cancelNetworkSearch();
  }, [activeTab, cancelNetworkSearch]);

  const submitActiveSearch = () => {
    if (activeTab === 'local') {
      if (searchQ.trim()) router.push(`/search?scope=library&q=${encodeURIComponent(searchQ.trim())}`);
    } else {
      doNetworkSearch(networkSearchQ);
    }
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      // 网络搜索进行中忽略 Enter，避免并行启动第二条轮询。
      if (activeTab === 'online' && networkSearchLoading) return;
      submitActiveSearch();
    }
  };

  // ── Selection (local tab only — online books have no stable ids) ───────────
  const enterBatchMode = (firstId?: string) => {
    setBatchMode(true);
    if (firstId) {
      setSelectedIds(new Set([firstId]));
      lastSelectedIdRef.current = firstId;
    }
  };

  const exitBatchMode = () => {
    setBatchMode(false);
    setSelectedIds(new Set());
    lastSelectedIdRef.current = null;
  };

  const toggleSelect = (id: string, mods: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }) => {
    if (!batchMode) return;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      const orderedIds = books.map((b) => String(b.id));
      const anchor = lastSelectedIdRef.current;
      if (mods.shiftKey && anchor && orderedIds.includes(anchor)) {
        const a = orderedIds.indexOf(anchor);
        const b = orderedIds.indexOf(id);
        if (a !== -1 && b !== -1) {
          const [lo, hi] = a < b ? [a, b] : [b, a];
          const shouldSelect = !prev.has(id);
          for (let i = lo; i <= hi; i++) next.add(orderedIds[i]);
          if (!shouldSelect) for (let i = lo; i <= hi; i++) next.delete(orderedIds[i]);
        }
      } else {
        if (next.has(id)) next.delete(id);
        else next.add(id);
        lastSelectedIdRef.current = id;
      }
      return next;
    });
  };

  const selectAll = () => {
    setSelectedIds(new Set(books.map((b) => String(b.id))));
  };

  const deselectAll = () => {
    setSelectedIds(new Set());
    lastSelectedIdRef.current = null;
  };

  // ── Single-item actions (from right-click / long-press menu) ────────────
  const addToShelf = async (id: string) => {
    const book = books.find((b) => String(b.id) === id);
    if (!book) return;
    try {
      const res = await request(`${serverUrl}/api/book/${id}/shelf`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ shelf: true }),
      });
      const data = await res.json();
      if (data.err === 'ok') {
        await invalidateBookReadCaches(serverUrl, id);
        useBrowseStateStore.getState().markShelfDirty();
        toast(`《${book.title}》已加入书架`);
      }
      else toast(data.msg || '加入失败');
    } catch {
      toast('加入失败，请检查网络');
    }
  };

  const removeFromShelf = async (id: string) => {
    const book = books.find((b) => String(b.id) === id);
    if (!book) return;
    try {
      const res = await request(`${serverUrl}/api/book/${id}/shelf`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ shelf: false }),
      });
      const data = await res.json();
      if (data.err === 'ok') {
        await invalidateBookReadCaches(serverUrl, id);
        useBrowseStateStore.getState().markShelfDirty();
        toast(`《${book.title}》已移出书架`);
      }
      else toast(data.msg || '移出失败');
    } catch {
      toast('移出失败，请检查网络');
    }
  };

  const downloadOne = async (id: string) => {
    const book = books.find((b) => String(b.id) === id);
    if (!book) return;
    const format = (book.files?.[0]?.format || 'epub').toLowerCase();
    if (!beginOfflineDownload(serverUrl, id, format)) {
      toast(`《${book.title}》正在下载中`);
      return;
    }
    try {
      await startManagedOfflineBookDownload({
        serverUrl,
        bookId: id,
        title: book.title,
        author: book.author || book.authors?.map((item) => item.name).filter(Boolean).join('、'),
        inShelf: Boolean(book.state?.wants),
        coverUrl: resolveServerAssetUrl(serverUrl, book.img || book.thumb),
        format,
      });
      toast(`《${book.title}》已下载`);
    } catch {
      toast('下载失败');
    } finally {
      endOfflineDownload(serverUrl, id, format);
    }
  };

  const buildMenuItems = (book: BookItem): ContextMenuItem[] => {
    const inShelf = Boolean((book as any).state?.wants);
    return [
      {
        key: inShelf ? 'remove' : 'add',
        label: inShelf ? '移出书架' : '加入书架',
        icon: <Check className="w-3.5 h-3.5" />,
        onClick: () => (inShelf ? removeFromShelf(String(book.id)) : addToShelf(String(book.id))),
      },
      ...(isTauriApp
        ? [{
            key: 'download',
            label: '下载',
            icon: <Download className="w-3.5 h-3.5" />,
            onClick: () => downloadOne(String(book.id)),
          }]
        : []),
      { key: 'sep-1', label: '', separator: true },
      {
        key: 'select-many',
        label: '选择多本',
        icon: <ListChecks className="w-3.5 h-3.5" />,
        onClick: () => enterBatchMode(String(book.id)),
      },
    ];
  };

  const openContextMenu = (bookId: string, x: number, y: number) => {
    setContextMenu({ x, y, bookId });
  };

  // ── Network-book actions (在线书库) ─────────────────────────────────────────
  const openNetworkContextMenu = (book: NetworkBook, x: number, y: number) => {
    setNetworkContextMenu({ x, y, book });
  };

  const openNetworkBookUnavailable = (book: NetworkBook) => {
    toast(`《${book.title || book.name || '该书'}》的书源未提供链接，无法查看详情或保存，可尝试搜索书名。`);
  };

  const saveNetworkBookWithFeedback = async (book: NetworkBook) => {
    const sourceId = book.source_id;
    if (sourceId == null || !book.book_url) {
      toast('缺少书源信息，无法保存。');
      return;
    }
    const key = `${sourceId}:${book.book_url}`;
    if (networkSavingKeys.has(key)) return;
    setNetworkSavingKeys((prev) => new Set(prev).add(key));
    const controller = new AbortController();
    networkSaveAbortRef.current.add(controller);
    const title = book.title || book.name || '该书';
    try {
      await saveNetworkBook(serverUrl, sourceId, book.book_url);
      if (controller.signal.aborted) return;
      toast(`已开始保存《${title}》到本地书库`);
      const result = await pollNetworkSaveForBook(serverUrl, sourceId, book.book_url, {
        intervalMs: 1500,
        maxMisses: 3,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (result.status === 'completed') {
        await invalidateLibraryReadCaches(serverUrl);
        toast(`《${title}》已保存到书库`);
      } else if (result.status === 'failed') {
        toast(`《${title}》保存失败：${result.error || '未知错误'}`);
      } else if (result.status === 'timeout') {
        toast(`《${title}》保存超时，请稍后到书库查看或重试。`);
      } else if (result.status === 'lost') {
        toast('保存进度丢失，可能服务器已重启，请稍后重试。');
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof MokeApiError && error.code === 'permission.not_permit') {
        toast('当前账号没有保存网络书的权限，请联系管理员在后台开启「保存」权限。');
        return;
      }
      if (error instanceof MokeApiError && error.code === 'user.need_login') {
        toast('登录状态已失效，请重新登录后重试。');
        router.push('/login');
        return;
      }
      toast(getErrorMessage(error, '保存失败，请检查网络或登录状态。'));
    } finally {
      networkSaveAbortRef.current.delete(controller);
      setNetworkSavingKeys((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  };

  const buildNetworkMenuItems = (book: NetworkBook): ContextMenuItem[] => {
    const sourceId = book.source_id;
    const title = book.title || book.name || '该书';
    return [
      {
        key: 'open',
        label: '查看详情',
        icon: <BookOpen className="w-3.5 h-3.5" />,
        disabled: sourceId == null || !book.book_url,
        onClick: () => {
          if (sourceId != null && book.book_url) {
            router.push(buildNetworkBookHref(sourceId, book.book_url));
          }
        },
      },
      { key: 'sep-1', label: '', separator: true },
      {
        key: 'save',
        label: '保存到本地书库',
        icon: <Download className="w-3.5 h-3.5" />,
        disabled:
          sourceId == null || !book.book_url || networkSavingKeys.has(`${sourceId}:${book.book_url}`),
        onClick: () => void saveNetworkBookWithFeedback(book),
      },
    ];
  };

  // Empty selection while in batch mode → leave batch mode.
  useEffect(() => {
    if (!batchMode) return;
    if (selectedIds.size === 0) setBatchMode(false);
  }, [selectedIds, batchMode]);

  // ── Batch actions ─────────────────────────────────────────────────────────
  const runBatch = async (action: BatchAction): Promise<{ ok: number; fail: number }> => {
    if (selectedIds.size === 0) return { ok: 0, fail: 0 };
    const ids = Array.from(selectedIds);
    let ok = 0;
    let fail = 0;

    if (action === 'add-shelf') {
      const results = await Promise.allSettled(
        ids.map((id) => request(`${serverUrl}/api/book/${id}/shelf`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ shelf: true }),
        }).then((r) => r.json())),
      );
      for (const r of results) {
        if (r.status === 'fulfilled' && r.value?.err === 'ok') ok++;
        else fail++;
      }
      const succeededIds = ids.filter((_, index) => {
        const result = results[index];
        return result.status === 'fulfilled' && result.value?.err === 'ok';
      });
      await Promise.all(succeededIds.map((id) => invalidateBookReadCaches(serverUrl, id)));
      if (succeededIds.length > 0) useBrowseStateStore.getState().markShelfDirty();
      exitBatchMode();
      if (ok > 0) toast(`已加入 ${ok} 本到书架`);
      if (fail > 0) toast(`${fail} 本加入失败`);
    } else if (action === 'download') {
      let skipped = 0;
      for (const id of ids) {
        const book = books.find((b) => String(b.id) === id);
        if (!book) { fail++; continue; }
        const format = (book.files?.[0]?.format || 'epub').toLowerCase();
        if (!beginOfflineDownload(serverUrl, id, format)) { skipped++; continue; }
        try {
          await startManagedOfflineBookDownload({
            serverUrl,
            bookId: id,
            title: book.title,
            author: book.author || book.authors?.map((item) => item.name).filter(Boolean).join('、'),
            inShelf: Boolean(book.state?.wants),
            coverUrl: resolveServerAssetUrl(serverUrl, book.img || book.thumb),
            format,
          });
          ok++;
        } catch { fail++; }
        finally { endOfflineDownload(serverUrl, id, format); }
      }
      exitBatchMode();
      if (ok > 0) toast(`已下载 ${ok} 本`);
      if (fail > 0) toast(`${fail} 本下载失败`);
      if (skipped > 0) toast(`${skipped} 本正在下载中，已跳过`);
    }
    return { ok, fail };
  };

  // ── Pagination helpers ───────────────────────────────────────────────────────
  const totalPages = Math.ceil(total / pageSize);

  const getPageNumbers = () => {
    const pages: (number | string)[] = [];
    if (totalPages <= 7) {
      for (let i = 1; i <= totalPages; i++) pages.push(i);
    } else if (currentPage <= 4) {
      pages.push(1, 2, 3, 4, 5, '...', totalPages);
    } else if (currentPage >= totalPages - 3) {
      pages.push(1, '...', totalPages - 4, totalPages - 3, totalPages - 2, totalPages - 1, totalPages);
    } else {
      pages.push(1, '...', currentPage - 1, currentPage, currentPage + 1, '...', totalPages);
    }
    return pages;
  };

  const updateFilter = (type: 'format' | 'tag', value: string) => {
    setCurrentPage(1);
    if (type === 'format') setSelectedFormat(value);
    if (type === 'tag') setSelectedTag(value);
  };

  const updateLibrarySortOrder = (value: string) => {
    setCurrentPage(1);
    setLibrarySortOrder(value as LibrarySortOrder);
  };

  const updateLibraryBrowseMode = (value: LibraryBrowseMode) => {
    setCurrentPage(1);
    setLibraryBrowseMode(value);
  };

  // ── Render helpers ───────────────────────────────────────────────────────────
  const activeSearchQ = activeTab === 'local' ? searchQ : networkSearchQ;
  const setActiveSearchQ = activeTab === 'local'
    ? setSearchQ
    : (v: string) => { setNetworkSearchQ(v); if (!v.trim()) setNetworkSearchMode(false); };

  const searchPlaceholder = '搜索书籍';

  const latestLibrarySnapshotRef = useRef<LibraryBrowseSnapshot<BookItem, NetworkSource, NetworkCategory, NetworkBook> | null>(null);

  useEffect(() => {
    const snapshot: LibraryBrowseSnapshot<BookItem, NetworkSource, NetworkCategory, NetworkBook> = {
      scopeKey,
      activeTab,
      localQueryKey: localLoading ? '' : localQueryKey,
      selectedFormat,
      selectedTag,
      tagOptions,
      currentPage,
      books,
      total,
      nextOffset,
      hasMore,
      searchQ,
      localScrollTop: localScrollTopRef.current,
      networkSources,
      selectedSourceId,
      categories,
      selectedCategoryUrl,
      networkBooks,
      networkPage,
      networkSearchQ,
      networkSearchMode,
      networkSearchResults,
      onlineScrollTop: onlineScrollTopRef.current,
    };
    latestLibrarySnapshotRef.current = snapshot;
    useBrowseStateStore.getState().saveLibrary(snapshot);
  }, [
    scopeKey,
    activeTab,
    localLoading,
    localQueryKey,
    selectedFormat,
    selectedTag,
    tagOptions,
    currentPage,
    books,
    total,
    nextOffset,
    hasMore,
    searchQ,
    networkSources,
    selectedSourceId,
    categories,
    selectedCategoryUrl,
    networkBooks,
    networkPage,
    networkSearchQ,
    networkSearchMode,
    networkSearchResults,
  ]);

  useEffect(() => {
    return () => {
      if (!latestLibrarySnapshotRef.current) return;
      useBrowseStateStore.getState().saveLibrary({
        ...latestLibrarySnapshotRef.current,
        localScrollTop: localScrollTopRef.current,
        onlineScrollTop: onlineScrollTopRef.current,
      });
    };
  }, []);

  const headerSection = (
    <header className="flex flex-col gap-3 border-b border-amber-950/10 bg-[#fffdf8]/80 px-4 py-3 backdrop-blur-xl sm:px-6 md:flex-row md:items-center md:gap-4 md:px-8 md:py-5 dark:bg-background/80 eink:!bg-white">
      <div className="shrink-0">
        {activeTab === 'local' ? (
          <>
            <p className="text-xs font-medium text-primary/80">共 {total} 本藏书</p>
            <h1 className="text-xl font-semibold tracking-tight text-foreground sm:text-2xl">全部藏书</h1>
          </>
        ) : (
          <>
            <p className="text-xs font-medium text-primary/80">在线书库</p>
            <h1 className="text-xl font-semibold tracking-tight text-foreground sm:text-2xl">在线书库</h1>
          </>
        )}
      </div>
      <div className="hidden flex-1 md:block" />

      <div className="flex w-full min-w-0 items-center gap-2 md:w-auto">
        {/* Search — switches mode per tab */}
        <div className="flex min-w-0 flex-1 items-center gap-2 md:w-[390px] md:flex-none">
          <div className="relative min-w-0 flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none" />
            <input
              type="search"
              placeholder={searchPlaceholder}
              value={activeSearchQ}
              onChange={(e) => setActiveSearchQ(e.target.value)}
              onKeyDown={handleSearchKeyDown}
              className="w-full h-10 pl-10 pr-3 text-sm rounded-2xl border border-amber-950/10 bg-white/70 text-foreground shadow-sm outline-none transition focus:border-primary/60 focus:bg-white"
            />
          </div>
          <button
            type="button"
            onClick={submitActiveSearch}
            disabled={!activeSearchQ.trim() || (activeTab === 'online' && networkSearchLoading)}
            className="h-10 shrink-0 rounded-2xl bg-primary px-4 text-sm font-semibold text-primary-foreground shadow-sm transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {activeTab === 'online' && networkSearchLoading ? '搜索中' : '搜索'}
          </button>
        </div>
        <ViewModeToggle value={viewMode} onChange={setViewMode} className="ml-1 shrink-0" />
      </div>
    </header>
  );

  const tabsSection = (
    <div className="relative border-b border-amber-950/10 bg-white/35 px-4 backdrop-blur-sm sm:px-6 md:px-8 dark:bg-card/35 eink:!bg-white">
      <div className="flex items-center gap-8 relative">
        <button
          onClick={() => setActiveTab('local')}
          className={cn('py-2.5 text-sm transition-colors duration-200 md:py-3', activeTab === 'local' ? 'text-foreground font-medium' : 'text-muted-foreground')}
        >本地</button>
        {!offlineMode && <button
          onClick={() => setActiveTab('online')}
          className={cn('py-2.5 text-sm transition-colors duration-200 md:py-3', activeTab === 'online' ? 'text-foreground font-medium' : 'text-muted-foreground')}
        >在线</button>}
        <div
          className="absolute bottom-0 h-[2px] rounded-full bg-foreground transition-all duration-300 ease-out"
          style={{ left: activeTab === 'local' ? '0' : '52px', width: '28px' }}
        />
      </div>
    </div>
  );

  return (
    <DesktopLayout>
      {/* ══════════════════════════════════════════
          LOCAL TAB
      ══════════════════════════════════════════ */}
      {activeTab === 'local' ? (
        <>
          <div ref={localScrollRef} className="flex-1 min-h-0 overflow-auto">
            {headerSection}
            {tabsSection}

            <div className={cn(
              'z-20 border-b border-amber-950/10 px-3 py-2 transition-shadow sm:px-6 md:px-8 md:py-3',
              filterBarPinned
                ? 'sticky top-0 bg-[#fffdf8]/90 backdrop-blur-xl shadow-[0_8px_24px_-18px_rgba(74,57,35,0.45)] dark:bg-background/90 eink:!bg-white eink:!shadow-none'
                : 'relative bg-white/25 dark:bg-card/20',
            )}>
              <div className="flex items-center gap-2 rounded-2xl app-card px-3 py-2 sm:rounded-3xl sm:px-4 sm:py-2.5">
                <div className="flex min-w-0 flex-1 items-center gap-x-3 gap-y-2 overflow-x-auto no-scrollbar md:gap-5">
                  <FilterSelect label="格式" value={selectedFormat} options={['全部', 'EPUB', 'PDF', 'MOBI', 'TXT', 'AZW3']} onChange={(v) => updateFilter('format', v)} />
                  <TagFilterSelect value={selectedTag} options={tagOptions} onChange={(v) => updateFilter('tag', v)} />
                  <div className="flex shrink-0 items-center gap-1.5">
                    <span className="shrink-0 text-xs text-muted-foreground">排序</span>
                    <Select
                      value={librarySortOrder}
                      onChange={updateLibrarySortOrder}
                      minPanelWidth={168}
                      aria-label={`入库顺序：${librarySortOrder === 'asc' ? '正序（最早入库）' : '倒序（最新入库）'}`}
                      className="focus-visible:ring-2 focus-visible:ring-foreground focus-visible:ring-offset-2"
                      options={[
                        { value: 'desc', label: '倒序（最新入库）' },
                        { value: 'asc', label: '正序（最早入库）' },
                      ]}
                    />
                  </div>
                  <div role="group" aria-label="书库浏览方式" className="flex shrink-0 items-center rounded-lg border border-amber-950/10 bg-white/65 p-1 shadow-sm">
                    {([
                      ['continuous', '连续滚动'],
                      ['paged', '分页'],
                    ] as const).map(([mode, label]) => (
                      <button
                        key={mode}
                        type="button"
                        aria-pressed={libraryBrowseMode === mode}
                        onClick={() => updateLibraryBrowseMode(mode)}
                        className={cn(
                          'h-7 whitespace-nowrap rounded-md px-2.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground focus-visible:ring-offset-2',
                          libraryBrowseMode === mode
                            ? 'bg-background font-medium text-foreground shadow-sm eink:!bg-black eink:!text-white'
                            : 'text-muted-foreground hover:bg-muted hover:text-foreground eink:!bg-white eink:!text-black',
                        )}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                <FilterPinButton pinned={filterBarPinned} onToggle={() => setFilterBarPinned(!filterBarPinned)} />
              </div>
            </div>

            <div className="px-4 py-4 sm:px-6 sm:py-5 md:px-8 md:py-8">
              {localLoading ? (
                <div className="flex items-center justify-center h-64">
                  <div className="h-8 w-8 animate-spin rounded-full border-2 border-muted-foreground/20 border-t-primary" />
                </div>
              ) : books.length === 0 ? (
                <div className="rounded-[28px] app-glass px-5 py-12 text-center sm:rounded-[32px] sm:px-8 sm:py-16">
                  <p className="text-lg font-semibold text-foreground">没有找到匹配的书籍</p>
                  <p className="mt-2 text-sm text-muted-foreground">可以调整格式或分类筛选条件后再试。</p>
                </div>
              ) : viewMode === 'rows' ? (
                <BookTable
                  key={libraryBrowseMode + '-' + librarySortOrder}
                  books={books as BookRow[]}
                  batchMode={batchMode}
                  selectedIds={selectedIds}
                  onToggleSelect={toggleSelect}
                  onContextAction={openContextMenu}
                  paged={libraryBrowseMode === 'paged' && totalPages > 1}
                  onSortChange={() => {
                    if (libraryBrowseMode === 'paged') setCurrentPage(1);
                  }}
                />
              ) : (
                <div className={cn('rounded-[24px] app-card p-2 sm:rounded-[30px] sm:p-4', viewMode === 'grid' ? 'grid grid-cols-2 gap-x-3 gap-y-5 sm:grid-cols-3 sm:gap-x-4 sm:gap-y-7 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6' : 'grid grid-cols-1 gap-1 lg:grid-cols-2 lg:gap-4')}>
                  {books.map((book, index) => {
                    const authorName = book.author || book.authors?.[0]?.name || '';
                    const bookId = String(book.id);
                    const coverUrl = resolveServerAssetUrl(serverUrl, book.img || book.thumb);
                    const selected = selectedIds.has(bookId);
                    // Build interaction handlers: batch mode toggles selection; otherwise
                    // right-click / long-press opens the context menu.
                    const cardHandlers = batchMode
                      ? {
                          onClick: (e: React.MouseEvent) => {
                            e.preventDefault();
                            e.stopPropagation();
                            toggleSelect(bookId, { shiftKey: e.shiftKey, metaKey: e.metaKey, ctrlKey: e.ctrlKey });
                          },
                          onContextMenu: (e: React.MouseEvent) => {
                            e.preventDefault();
                            toggleSelect(bookId, { shiftKey: e.shiftKey, metaKey: e.metaKey, ctrlKey: e.ctrlKey });
                          },
                        }
                      : makeLongPressHandlers(bookId, openContextMenu);
                    return viewMode === 'grid' ? (
                      <Link key={bookId} href={`/detail?id=${bookId}`} {...cardHandlers} className={`book-card-motion group relative flex flex-col gap-3 rounded-[22px] p-2.5 transition-all duration-300 hover:bg-white/65 hover:shadow-[0_18px_45px_-30px_rgba(74,57,35,0.65)] ${selected ? 'ring-2 ring-primary/60 bg-white/70' : batchMode ? 'cursor-pointer' : ''}`}>
                        <div className="book-cover-motion relative w-full overflow-hidden rounded-[18px] bg-white book-cover-shadow ring-1 ring-black/5 transition-all duration-300 ease-out group-hover:-translate-y-1.5" style={{ aspectRatio: '2/3' }}>
                          {coverUrl ? (
                            <AuthImage
                              thumb
                              src={coverUrl}
                              alt={book.title}
                              className="book-cover-media w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
                              loading={index === 0 ? 'eager' : 'lazy'}
                              fetchPriority={index === 0 ? 'high' : 'auto'}
                              fallback={
                                <BookCoverFallback title={book.title} seed={bookId} className="book-cover-media" textClassName="text-2xl" />
                              }
                            />
                          ) : (
                            <BookCoverFallback title={book.title} seed={bookId} className="book-cover-media" textClassName="text-2xl" />
                          )}
                          <div className="absolute inset-x-0 top-0 h-1/3 bg-gradient-to-b from-white/18 to-transparent opacity-80" />
                          <div className="absolute inset-y-0 left-0 w-[10%] bg-gradient-to-r from-black/18 via-black/4 to-transparent mix-blend-multiply" />
                          <div className={`absolute top-2 right-2 z-10 w-5 h-5 rounded-full flex items-center justify-center shadow-sm transition-all duration-200 ease-out ${batchMode ? 'opacity-100' : 'opacity-0 scale-50 pointer-events-none'}`}>
                            <span className={`flex items-center justify-center w-5 h-5 rounded-full transition-all duration-150 ${selected ? 'bg-primary text-primary-foreground scale-100' : 'bg-white/70 border-2 border-muted-foreground/30 scale-90'}`}>
                              {selected && <span className="text-[10px] font-bold">✓</span>}
                            </span>
                          </div>
                        </div>
                        <div className="flex flex-col gap-0.5 px-0.5">
                          <span className="book-title-motion text-sm font-semibold truncate text-foreground">{book.title}</span>
                          {authorName && <span className="text-xs truncate text-muted-foreground">{authorName}</span>}
                        </div>
                      </Link>
                    ) : (
                      <Link key={bookId} href={`/detail?id=${bookId}`} {...cardHandlers} className={`book-list-motion group flex min-w-0 items-center gap-3 rounded-2xl border border-transparent px-2 py-3 transition-all hover:border-amber-950/10 hover:bg-white/70 hover:shadow-sm sm:gap-4 sm:px-3 sm:py-4 ${selected ? 'bg-white/70 ring-1 ring-primary/40' : batchMode ? 'cursor-pointer' : ''}`}>
                        <div className={`overflow-hidden shrink-0 transition-[width,opacity] duration-200 ease-out ${batchMode ? 'w-5 opacity-100' : 'w-0 opacity-0'}`}>
                          <div className={`w-5 h-5 rounded-full flex items-center justify-center transition-all duration-150 ${selected ? 'bg-primary text-primary-foreground scale-100' : 'border-2 border-muted-foreground/30 scale-90'}`}>
                            {selected && <span className="text-[10px] font-bold">✓</span>}
                          </div>
                        </div>
                        <div className="book-list-cover-motion h-[72px] w-12 rounded-md overflow-hidden shadow-card shrink-0 flex items-center justify-center relative sm:h-[84px] sm:w-14">
                          {coverUrl ? (
                            <AuthImage
                              thumb
                              src={coverUrl}
                              alt={book.title}
                              className="w-full h-full object-cover"
                              loading={index === 0 ? 'eager' : 'lazy'}
                              fetchPriority={index === 0 ? 'high' : 'auto'}
                              fallback={
                                <BookCoverFallback title={book.title} seed={bookId} textClassName="text-xs" />
                              }
                            />
                          ) : (
                            <BookCoverFallback title={book.title} seed={bookId} textClassName="text-xs" />
                          )}
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="book-title-motion line-clamp-2 text-sm font-semibold leading-5 text-foreground">{book.title}</p>
                          {authorName && <p className="text-xs text-muted-foreground truncate">{authorName}</p>}
                        </div>
                        <span className="shrink-0 rounded-md border border-border/40 bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">{book.files?.[0]?.format?.toUpperCase() || 'EPUB'}</span>
                      </Link>
                    );
                  })}
                </div>
              )}
              {libraryBrowseMode === 'continuous' && books.length > 0 && (
                <div ref={loadMoreSentinelRef} className="flex min-h-16 items-center justify-center pt-5 text-sm tabular-nums text-muted-foreground" aria-live="polite">
                  {localAppending ? (
                    <span className="inline-flex items-center gap-2">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      已加载 {books.length} / {total}
                    </span>
                  ) : loadMoreError ? (
                    <div className="flex max-w-full flex-wrap items-center justify-center gap-2 text-center">
                      <span>{loadMoreError}</span>
                      <button
                        type="button"
                        onClick={() => void loadBooks(nextOffset, true)}
                        className="rounded-md border border-border bg-background px-3 py-1.5 text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground focus-visible:ring-offset-2"
                      >
                        重试加载
                      </button>
                    </div>
                  ) : hasMore ? (
                    <span>已加载 {books.length} / {total}</span>
                  ) : (
                    <span>已加载全部，共 {books.length} 本</span>
                  )}
                </div>
              )}
            </div>
          </div>

          {libraryBrowseMode === 'paged' && totalPages > 1 && (
            <div className="flex shrink-0 items-center justify-center gap-1.5 overflow-x-auto border-t border-amber-950/10 bg-white/35 px-4 py-4 backdrop-blur-sm sm:px-8 md:py-5">
              <button onClick={() => setCurrentPage(p => Math.max(1, p - 1))} disabled={currentPage === 1}
                className="flex items-center justify-center h-8 px-3 text-sm rounded-sm transition-colors text-muted-foreground hover:bg-muted disabled:opacity-50 disabled:hover:bg-transparent">上一页</button>
              {getPageNumbers().map((label, i) => (
                <button key={i} onClick={() => typeof label === 'number' && setCurrentPage(label)} disabled={label === '...'}
                  className={cn('flex items-center justify-center w-8 h-8 text-sm rounded-sm transition-colors',
                    label === currentPage ? 'bg-foreground text-primary-foreground font-medium' : 'text-muted-foreground hover:bg-muted',
                    label === '...' && 'hover:bg-transparent cursor-default'
                  )}>{label}</button>
              ))}
              <button onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))} disabled={currentPage === totalPages}
                className="flex items-center justify-center h-8 px-3 text-sm rounded-sm transition-colors text-muted-foreground hover:bg-muted disabled:opacity-50 disabled:hover:bg-transparent">下一页</button>
            </div>
          )}
        </>
      ) : (
        /* ══════════════════════════════════════════
            ONLINE TAB
        ══════════════════════════════════════════ */
        <>
          <div ref={onlineScrollRef} className="flex-1 min-h-0 overflow-auto">
            {headerSection}
            {tabsSection}

            {/* ── Filter bar (书源 + 分类，与本地书库样式一致) ── */}
            {!networkSearchMode && (
              <div className={cn(
                'z-20 border-b border-amber-950/10 px-3 py-2 transition-shadow sm:px-6 md:px-8 md:py-3',
                filterBarPinned
                  ? 'sticky top-0 bg-[#fffdf8]/90 backdrop-blur-xl shadow-[0_8px_24px_-18px_rgba(74,57,35,0.45)] dark:bg-background/90 eink:!bg-white eink:!shadow-none'
                  : 'relative bg-white/25 dark:bg-card/20',
              )}>
                <div className="flex items-center gap-2 rounded-2xl app-card px-3 py-2 sm:rounded-3xl sm:px-4 sm:py-2.5">
                  <div className="flex min-w-0 flex-1 items-center gap-3 overflow-x-auto no-scrollbar md:gap-5">
                    {/* 书源选择 */}
                    <div className="flex shrink-0 items-center gap-1.5">
                      <span className="text-xs shrink-0 text-muted-foreground">书源</span>
                      <Select
                        value={selectedSourceId === null ? '' : String(selectedSourceId)}
                        onChange={(v) => {
                          setSelectedSourceId(v === '' ? null : Number(v));
                          setNetworkPage(1);
                        }}
                        options={[
                          { value: '', label: '请选择书源' },
                          ...networkSources.map((s) => ({ value: String(s.id), label: s.name })),
                        ]}
                        loading={networkSourcesLoading}
                      />
                    </div>

                    {/* 分类选择，仅在选择书源后出现 */}
                    {selectedSourceId !== null && (
                      <div className="flex shrink-0 items-center gap-1.5">
                        <span className="text-xs shrink-0 text-muted-foreground">分类</span>
                        <Select
                          value={selectedCategoryUrl ?? ''}
                          onChange={(v) => {
                            setSelectedCategoryUrl(v === '' ? null : v);
                            setNetworkPage(1);
                          }}
                          options={[
                            { value: '', label: '请选择分类' },
                            ...categories.map((c) => ({ value: c.url, label: c.name })),
                          ]}
                          loading={categoriesLoading}
                        />
                      </div>
                    )}
                  </div>
                  <FilterPinButton pinned={filterBarPinned} onToggle={() => setFilterBarPinned(!filterBarPinned)} />
                </div>
              </div>
            )}

            {/* ── Network search results ── */}
            {networkSearchMode ? (
              <div className="px-4 py-4 sm:px-6 sm:py-5 md:px-8 md:py-8">
                <div className="flex items-center gap-3 mb-6">
                  <button
                    onClick={() => { cancelNetworkSearch(); setNetworkSearchMode(false); setNetworkSearchQ(''); setNetworkSearchResults([]); }}
                    className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground transition-colors"
                  >
                    <ArrowLeft className="w-4 h-4" />
                    返回浏览
                  </button>
                  <span className="text-sm text-muted-foreground">·</span>
                  <span className="text-sm font-medium text-foreground">搜索"{networkSearchQ}"</span>
                  {networkSearchLoading && <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />}
                </div>

                {networkSearchLoading && networkSearchResults.length === 0 ? (
                  <div className="flex items-center justify-center h-64">
                    <div className="h-8 w-8 animate-spin rounded-full border-2 border-muted-foreground/20 border-t-primary" />
                  </div>
                ) : networkSearchResults.length === 0 ? (
                  <div className="rounded-[28px] app-glass px-5 py-12 text-center sm:rounded-[32px] sm:px-8 sm:py-16">
                    <p className="text-lg font-semibold text-foreground">没有找到相关书籍</p>
                    <p className="mt-2 text-sm text-muted-foreground">换个关键词试试。</p>
                  </div>
                ) : viewMode === 'rows' ? (
                  <NetworkBookTable books={networkSearchResults} onContextAction={openNetworkContextMenu} />
                ) : (
                  <NetworkBookGrid books={networkSearchResults} viewMode={viewMode} onContextAction={openNetworkContextMenu} onOpenUnavailable={openNetworkBookUnavailable} />
                )}
              </div>
            ) : (
              /* ── Browse books / empty states ── */
              <div className="px-4 py-4 sm:px-6 sm:py-5 md:px-8 md:py-8">
                {/* 未选书源 */}
                {selectedSourceId === null ? (
                  <div className="rounded-[28px] app-glass px-5 py-12 text-center sm:rounded-[32px] sm:px-8 sm:py-16">
                    <p className="text-lg font-semibold text-foreground">请先选择一个书源</p>
                    <p className="mt-2 text-sm text-muted-foreground">在上方筛选栏选择书源，即可浏览该书源的书籍分类。</p>
                  </div>
                ) : /* 已选书源但未选分类 */
                selectedCategoryUrl === null ? (
                  <div className="rounded-[28px] app-glass px-5 py-12 text-center sm:rounded-[32px] sm:px-8 sm:py-16">
                    <p className="text-lg font-semibold text-foreground">请选择一个分类</p>
                    <p className="mt-2 text-sm text-muted-foreground">
                      已选择书源「{networkSources.find(s => s.id === selectedSourceId)?.name}」，请在上方继续选择分类。
                    </p>
                  </div>
                ) : /* 加载中 */
                networkBooksLoading ? (
                  <div className="flex items-center justify-center h-64">
                    <div className="h-8 w-8 animate-spin rounded-full border-2 border-muted-foreground/20 border-t-primary" />
                  </div>
                ) : /* 该分类下无书籍 */
                networkBooks.length === 0 ? (
                  <div className="rounded-[28px] app-glass px-5 py-12 text-center sm:rounded-[32px] sm:px-8 sm:py-16">
                    <p className="text-lg font-semibold text-foreground">该分类暂无书籍</p>
                    <p className="mt-2 text-sm text-muted-foreground">换个分类试试，或稍后再来看看。</p>
                  </div>
                ) : viewMode === 'rows' ? (
                  <NetworkBookTable books={networkBooks} onContextAction={openNetworkContextMenu} paged onSortChange={() => setNetworkPage(1)} />
                ) : (
                  <NetworkBookGrid books={networkBooks} viewMode={viewMode} onContextAction={openNetworkContextMenu} onOpenUnavailable={openNetworkBookUnavailable} />
                )}
              </div>
            )}
          </div>

          {/* 分页，仅在有书籍时显示 */}
          {!networkSearchMode && selectedCategoryUrl !== null && !networkBooksLoading && networkBooks.length > 0 && (
            <div className="flex shrink-0 items-center justify-center gap-3 border-t border-amber-950/10 bg-white/35 px-4 py-4 backdrop-blur-sm sm:px-8 md:py-5">
              <button
                onClick={() => setNetworkPage(p => Math.max(1, p - 1))}
                disabled={networkPage === 1}
                className="flex items-center justify-center h-8 px-3 text-sm rounded-sm transition-colors text-muted-foreground hover:bg-muted disabled:opacity-50 disabled:hover:bg-transparent"
              >上一页</button>
              <span className="text-sm text-muted-foreground">第 {networkPage} 页</span>
              <button
                onClick={() => setNetworkPage(p => p + 1)}
                disabled={networkBooksLoading}
                className="flex items-center justify-center h-8 px-3 text-sm rounded-sm transition-colors text-muted-foreground hover:bg-muted disabled:opacity-50 disabled:hover:bg-transparent"
              >下一页</button>
            </div>
          )}
        </>
      )}
      <BackToTopButton
        scrollContainerRef={activeTab === 'local' ? localScrollRef : onlineScrollRef}
        scrollKey={`${activeTab}-${networkSearchMode}`}
        elevated={batchMode}
      />
      <BatchActionBar
        batchMode={batchMode}
        selectedCount={selectedIds.size}
        totalCount={books.length}
        canAddShelf
        canRemoveShelf={false}
        canDownload={isTauriApp}
        onAction={runBatch}
        onClear={deselectAll}
        onSelectAll={selectAll}
        onExitBatchMode={exitBatchMode}
      />
      {contextMenu && (() => {
        const book = books.find((b) => String(b.id) === contextMenu.bookId);
        if (!book) return null;
        return (
          <BookContextMenu
            position={{ x: contextMenu.x, y: contextMenu.y }}
            items={buildMenuItems(book)}
            onClose={() => setContextMenu(null)}
          />
        );
      })()}
      {networkContextMenu && (() => {
        const book = networkContextMenu.book;
        return (
          <BookContextMenu
            position={{ x: networkContextMenu.x, y: networkContextMenu.y }}
            items={buildNetworkMenuItems(book)}
            onClose={() => setNetworkContextMenu(null)}
          />
        );
      })()}
    </DesktopLayout>
  );
}

// ── Sub-components ──────────────────────────────────────────────────────────────

function networkBookToRow(book: NetworkBook, idx: number): BookRow {
  const title = book.title || book.name || `未命名-${idx}`;
  const authorRaw = book.author || book.authors;
  const author = typeof authorRaw === 'string'
    ? authorRaw
    : Array.isArray(authorRaw)
      ? authorRaw.map((a) => (typeof a === 'string' ? a : a.name)).join(', ')
      : '';
  // Network books don't carry a stable id; synthesize one from the index so the table
  // can key rows. Rows are made clickable via `getRowHref`, which resolves the
  // network-book detail page from `source_id` + `book_url` (see NetworkBookTable).
  return {
    id: `network-${idx}`,
    title,
    author,
    img: book.cover_url || book.img || book.thumb,
    source_id: book.source_id,
    book_url: book.book_url,
  };
}

function NetworkBookTable({
  books,
  onContextAction,
  paged = false,
  onSortChange,
}: {
  books: NetworkBook[];
  onContextAction?: (book: NetworkBook, x: number, y: number) => void;
  /** 网络书籍也是分页加载时，排序只作用于当前页：显示提示并配合 onSortChange 重置页码。 */
  paged?: boolean;
  onSortChange?: (sort: SortState | null) => void;
}) {
  return (
    <BookTable
      books={books.map((b, i) => networkBookToRow(b, i))}
      getRowHref={(row) =>
        row.source_id != null && row.book_url ? buildNetworkBookHref(row.source_id, row.book_url) : ''
      }
      paged={paged}
      onSortChange={onSortChange}
      onContextAction={
        onContextAction
          ? (id, x, y) => {
              const idx = parseInt(String(id).replace(/^network-/, ''), 10);
              const book = books[idx];
              if (book) onContextAction(book, x, y);
            }
          : undefined
      }
    />
  );
}

function buildNetworkCardHandlers(
  book: NetworkBook,
  onContextAction: (book: NetworkBook, x: number, y: number) => void,
  onTap?: (book: NetworkBook) => void,
) {
  let pressTimer: number | null = null;
  let didLongPress = false;
  let touchX = 0;
  let touchY = 0;
  return {
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault();
      onContextAction(book, e.clientX, e.clientY);
    },
    onTouchStart: (e: React.TouchEvent) => {
      didLongPress = false;
      const t = e.touches[0];
      touchX = t?.clientX ?? 0;
      touchY = t?.clientY ?? 0;
      pressTimer = window.setTimeout(() => {
        didLongPress = true;
        if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(50);
        onContextAction(book, touchX, touchY);
      }, 500);
    },
    onTouchEnd: () => {
      if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; }
    },
    onTouchMove: () => {
      if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; }
    },
    onClick: (e: React.MouseEvent) => {
      if (didLongPress) { e.preventDefault(); e.stopPropagation(); return; }
      // 没有可打开链接的书：普通点击给提示（否则卡片是「死的」）
      if (onTap) onTap(book);
    },
  };
}

function NetworkBookGrid({
  books,
  viewMode,
  onContextAction,
  onOpenUnavailable,
}: {
  books: NetworkBook[];
  viewMode: ViewMode;
  onContextAction?: (book: NetworkBook, x: number, y: number) => void;
  /** 该书没有 book_url（无法打开详情）时，普通点击的回调（用于提示）。 */
  onOpenUnavailable?: (book: NetworkBook) => void;
}) {
  return (
    <div className={cn('rounded-[24px] app-card p-2 sm:rounded-[30px] sm:p-4', viewMode === 'grid' ? 'grid grid-cols-2 gap-x-3 gap-y-5 sm:grid-cols-3 sm:gap-x-4 sm:gap-y-7 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6' : 'grid grid-cols-1 gap-1 lg:grid-cols-2 lg:gap-4')}>
      {books.map((book, idx) => {
        const title = book.title || book.name || '';
        const authorRaw = book.author || book.authors;
        const author = typeof authorRaw === 'string'
          ? authorRaw
          : Array.isArray(authorRaw)
            ? authorRaw.map((a) => (typeof a === 'string' ? a : a.name)).join(', ')
            : '';
        const coverUrl = book.cover_url || book.img || book.thumb;
        const coverSeed = `${title}:${idx}`;
        const href =
          book.source_id != null && book.book_url ? buildNetworkBookHref(book.source_id, book.book_url) : '';
        // 书源未提供 book_url 时没有可打开的详情页：让普通点击给出提示而不是死卡片。
        const cardHandlers = onContextAction
          ? buildNetworkCardHandlers(
              book,
              onContextAction,
              href ? undefined : onOpenUnavailable,
            )
          : {};

        if (viewMode === 'grid') {
          const card = (
            <>
              <div className="book-cover-motion relative w-full overflow-hidden rounded-[18px] bg-white book-cover-shadow ring-1 ring-black/5 transition-all duration-300 ease-out group-hover:-translate-y-1.5" style={{ aspectRatio: '2/3' }}>
                {coverUrl ? (
                  <img
                    src={coverUrl}
                    alt={title}
                    className="book-cover-media w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
                    loading={idx === 0 ? 'eager' : 'lazy'}
                    fetchPriority={idx === 0 ? 'high' : 'auto'}
                  />
                ) : (
                  <BookCoverFallback title={title} seed={coverSeed} className="book-cover-media" textClassName="text-2xl" />
                )}
                <div className="absolute inset-x-0 top-0 h-1/3 bg-gradient-to-b from-white/18 to-transparent opacity-80" />
                <div className="absolute inset-y-0 left-0 w-[10%] bg-gradient-to-r from-black/18 via-black/4 to-transparent mix-blend-multiply" />
              </div>
              <div className="flex flex-col gap-0.5 px-0.5">
                <span className="book-title-motion text-sm font-semibold truncate text-foreground">{title}</span>
                {author && <span className="text-xs truncate text-muted-foreground">{author}</span>}
              </div>
            </>
          );
          return href ? (
            <Link key={idx} href={href} {...cardHandlers} className="book-card-motion group flex flex-col gap-3 rounded-[22px] p-2.5 transition-all duration-300 hover:bg-white/65 hover:shadow-[0_18px_45px_-30px_rgba(74,57,35,0.65)]">
              {card}
            </Link>
          ) : (
            <div key={idx} {...cardHandlers} className="book-card-motion group flex flex-col gap-3 rounded-[22px] p-2.5 transition-all duration-300 hover:bg-white/65 hover:shadow-[0_18px_45px_-30px_rgba(74,57,35,0.65)]">
              {card}
            </div>
          );
        }

        const card = (
          <>
            <div className="book-list-cover-motion h-[72px] w-12 rounded-md overflow-hidden shadow-card shrink-0 flex items-center justify-center relative sm:h-[84px] sm:w-14">
              {coverUrl ? (
                <img
                  src={coverUrl}
                  alt={title}
                  className="w-full h-full object-cover"
                  loading={idx === 0 ? 'eager' : 'lazy'}
                  fetchPriority={idx === 0 ? 'high' : 'auto'}
                />
              ) : (
                <BookCoverFallback title={title} seed={coverSeed} textClassName="text-xs" />
              )}
            </div>
            <div className="flex-1 min-w-0">
              <p className="book-title-motion line-clamp-2 text-sm font-semibold leading-5 text-foreground">{title}</p>
              {author && <p className="text-xs text-muted-foreground truncate">{author}</p>}
            </div>
            <span className="shrink-0 rounded-md border border-border/40 bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">在线</span>
          </>
        );
        return href ? (
          <Link key={idx} href={href} {...cardHandlers} className="book-list-motion group flex min-w-0 items-center gap-3 rounded-2xl border border-transparent px-2 py-3 transition-all hover:border-amber-950/10 hover:bg-white/70 hover:shadow-sm sm:gap-4 sm:px-3 sm:py-4">
            {card}
          </Link>
        ) : (
          <div key={idx} {...cardHandlers} className="book-list-motion group flex min-w-0 items-center gap-3 rounded-2xl border border-transparent px-2 py-3 transition-all hover:border-amber-950/10 hover:bg-white/70 hover:shadow-sm sm:gap-4 sm:px-3 sm:py-4">
            {card}
          </div>
        );
      })}
    </div>
  );
}

function FilterSelect({ label, value, options, onChange }: { label: string; value: string; options: string[]; onChange: (value: string) => void }) {
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <span className="text-xs shrink-0 text-muted-foreground">{label}</span>
      <Select
        value={value}
        onChange={onChange}
        options={options.map((o) => ({ value: o, label: o }))}
      />
    </div>
  );
}

function TagFilterSelect({ value, options, onChange }: { value: string; options: string[]; onChange: (value: string) => void }) {
  const [showAllTags, setShowAllTags] = useState(false);
  const hasMoreTags = options.length > TAG_DROPDOWN_LIMIT;
  const compactTags = hasMoreTags
    ? Array.from(new Set([
        ...options.slice(0, TAG_DROPDOWN_LIMIT),
        ...(options.includes(value) ? [value] : []),
      ]))
    : options;
  const selectOptions = [
    ...compactTags.map((tag) => ({ value: tag, label: tag })),
    ...(hasMoreTags ? [{ value: MORE_TAGS_VALUE, label: '更多标签…' }] : []),
  ];

  return (
    <>
      <div className="flex shrink-0 items-center gap-1.5">
        <span className="text-xs shrink-0 text-muted-foreground">标签</span>
        <Select
          value={value}
          onChange={(nextValue) => {
            if (nextValue === MORE_TAGS_VALUE) {
              setShowAllTags(true);
              return;
            }
            onChange(nextValue);
          }}
          options={selectOptions}
        />
      </div>

      {showAllTags && (
        <TagPickerDialog
          value={value}
          options={options}
          onSelect={onChange}
          onClose={() => setShowAllTags(false)}
        />
      )}
    </>
  );
}

function TagPickerDialog({
  value,
  options,
  onSelect,
  onClose,
}: {
  value: string;
  options: string[];
  onSelect: (value: string) => void;
  onClose: () => void;
}) {
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };

    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose]);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-end justify-center bg-black/40 sm:items-center sm:p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="all-tags-title"
        className="flex max-h-[85dvh] w-full flex-col rounded-t-[28px] border border-amber-950/10 bg-white/95 shadow-2xl backdrop-blur sm:max-w-2xl sm:rounded-[28px]"
      >
        <div className="flex shrink-0 items-center justify-between border-b border-amber-950/10 px-5 py-4 sm:px-6">
          <div>
            <h2 id="all-tags-title" className="text-base font-semibold text-foreground">全部标签</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">共 {options.length} 个选项</p>
          </div>
          <button
            type="button"
            aria-label="关闭全部标签"
            onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-full border border-amber-950/10 text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid min-h-0 grid-cols-2 gap-2 overflow-y-auto overscroll-contain p-4 sm:grid-cols-3 sm:gap-3 sm:p-6">
          {options.map((tag) => {
            const isSelected = tag === value;
            return (
              <button
                key={tag}
                type="button"
                aria-pressed={isSelected}
                onClick={() => {
                  onSelect(tag);
                  onClose();
                }}
                className={cn(
                  'flex min-w-0 items-center gap-2 rounded-xl border px-3 py-2.5 text-left text-sm transition-colors',
                  isSelected
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-amber-950/10 bg-white/70 text-foreground hover:bg-muted/60',
                )}
              >
                <span className="min-w-0 flex-1 break-words">{tag}</span>
                {isSelected && <Check className="h-3.5 w-3.5 shrink-0" />}
              </button>
            );
          })}
        </div>
      </div>
    </div>,
    document.body,
  );
}
