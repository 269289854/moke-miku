import { create } from 'zustand';
// Relative `.ts` imports keep this store directly executable by Node's strip-types test runner.
import { isBrowseScopeMatch } from '../browse-scroll.ts';

export interface LibraryBrowseSnapshot<
  TBook = unknown,
  TSource = unknown,
  TCategory = unknown,
  TNetBook = unknown,
> {
  scopeKey: string;
  activeTab: 'local' | 'online';
  localQueryKey: string;
  selectedFormat: string;
  selectedTag: string;
  tagOptions: string[];
  currentPage: number;
  books: TBook[];
  total: number;
  nextOffset: number;
  hasMore: boolean;
  searchQ: string;
  localScrollTop: number;
  networkSources: TSource[];
  selectedSourceId: number | null;
  categories: TCategory[];
  selectedCategoryUrl: string | null;
  networkBooks: TNetBook[];
  networkPage: number;
  networkSearchQ: string;
  networkSearchMode: boolean;
  networkSearchResults: TNetBook[];
  onlineScrollTop: number;
}

export interface ShelfBrowseSnapshot<TBook = unknown> {
  scopeKey: string;
  books: TBook[];
  requiresLogin: boolean;
  shelfSearchQ: string;
  scrollTop: number;
  dirty: boolean;
}

export interface SearchBrowseSnapshot<TBook = unknown> {
  scopeKey: string;
  scope: 'library' | 'shelf';
  query: string;
  results: TBook[];
  searched: boolean;
  activeFilter: string;
  scrollTop: number;
}

export interface HistoryBrowseSnapshot<TItem = unknown> {
  scopeKey: string;
  activeTab: string;
  historyMap: Record<string, TItem[]>;
  scrollTop: number;
}

export interface BrowseState {
  library: LibraryBrowseSnapshot | null;
  shelf: ShelfBrowseSnapshot | null;
  search: SearchBrowseSnapshot | null;
  history: HistoryBrowseSnapshot | null;
  saveLibrary: <TBook, TSource, TCategory, TNetBook>(
    snapshot: LibraryBrowseSnapshot<TBook, TSource, TCategory, TNetBook>,
  ) => void;
  updateLibraryScroll: (tab: 'local' | 'online', scrollTop: number) => void;
  getScopedLibrary: <TBook = unknown, TSource = unknown, TCategory = unknown, TNetBook = unknown>(
    scopeKey: string,
  ) => LibraryBrowseSnapshot<TBook, TSource, TCategory, TNetBook> | null;
  saveShelf: <TBook>(snapshot: ShelfBrowseSnapshot<TBook>) => void;
  updateShelfScroll: (scrollTop: number) => void;
  markShelfDirty: () => void;
  getScopedShelf: <TBook = unknown>(scopeKey: string) => ShelfBrowseSnapshot<TBook> | null;
  saveSearch: <TBook>(snapshot: SearchBrowseSnapshot<TBook>) => void;
  updateSearchScroll: (scrollTop: number) => void;
  getScopedSearch: <TBook = unknown>(scopeKey: string) => SearchBrowseSnapshot<TBook> | null;
  saveHistory: <TItem>(snapshot: HistoryBrowseSnapshot<TItem>) => void;
  updateHistoryScroll: (scrollTop: number) => void;
  getScopedHistory: <TItem = unknown>(scopeKey: string) => HistoryBrowseSnapshot<TItem> | null;
  clearAll: () => void;
}

export function createBrowseStateStore() {
  return create<BrowseState>()((set, get) => ({
    library: null,
    shelf: null,
    search: null,
    history: null,

    saveLibrary: (snapshot) => set({ library: snapshot }),
    updateLibraryScroll: (tab, scrollTop) => set((state) => {
      if (!state.library) return state;
      return {
        library: tab === 'local'
          ? { ...state.library, localScrollTop: scrollTop }
          : { ...state.library, onlineScrollTop: scrollTop },
      };
    }),
    getScopedLibrary: <TBook = unknown, TSource = unknown, TCategory = unknown, TNetBook = unknown>(
      scopeKey: string,
    ) => {
      const snapshot = get().library;
      if (!snapshot || !isBrowseScopeMatch(snapshot.scopeKey, scopeKey)) return null;
      return snapshot as LibraryBrowseSnapshot<TBook, TSource, TCategory, TNetBook>;
    },

    saveShelf: (snapshot) => set({ shelf: snapshot }),
    updateShelfScroll: (scrollTop) => set((state) => {
      if (!state.shelf) return state;
      return { shelf: { ...state.shelf, scrollTop } };
    }),
    markShelfDirty: () => set((state) => {
      if (!state.shelf) return state;
      return { shelf: { ...state.shelf, dirty: true } };
    }),
    getScopedShelf: <TBook = unknown>(scopeKey: string) => {
      const snapshot = get().shelf;
      if (!snapshot || !isBrowseScopeMatch(snapshot.scopeKey, scopeKey)) return null;
      return snapshot as ShelfBrowseSnapshot<TBook>;
    },

    saveSearch: (snapshot) => set({ search: snapshot }),
    updateSearchScroll: (scrollTop) => set((state) => {
      if (!state.search) return state;
      return { search: { ...state.search, scrollTop } };
    }),
    getScopedSearch: <TBook = unknown>(scopeKey: string) => {
      const snapshot = get().search;
      if (!snapshot || !isBrowseScopeMatch(snapshot.scopeKey, scopeKey)) return null;
      return snapshot as SearchBrowseSnapshot<TBook>;
    },

    saveHistory: (snapshot) => set({ history: snapshot }),
    updateHistoryScroll: (scrollTop) => set((state) => {
      if (!state.history) return state;
      return { history: { ...state.history, scrollTop } };
    }),
    getScopedHistory: <TItem = unknown>(scopeKey: string) => {
      const snapshot = get().history;
      if (!snapshot || !isBrowseScopeMatch(snapshot.scopeKey, scopeKey)) return null;
      return snapshot as HistoryBrowseSnapshot<TItem>;
    },

    clearAll: () => set({
      library: null,
      shelf: null,
      search: null,
      history: null,
    }),
  }));
}

export const useBrowseStateStore = createBrowseStateStore();
