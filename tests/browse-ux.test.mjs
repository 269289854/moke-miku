import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  APP_SCROLL_TOP_EVENT,
  BACK_TO_TOP_THRESHOLD,
  buildBrowseScopeKey,
  dispatchScrollTopEvent,
  isBrowseScopeMatch,
  resolveScrollBehavior,
  scrollElementToTop,
  shouldShowBackToTop,
  subscribeScrollTopEvent,
} from '../src/lib/browse-scroll.ts';
import { createBrowseStateStore } from '../src/lib/store/browse-state.ts';

const read = (relPath) => readFileSync(fileURLToPath(new URL(relPath, import.meta.url)), 'utf8');

test('回到顶部阈值、墨水屏/减弱动态行为及容器滚动行为', () => {
  assert.equal(BACK_TO_TOP_THRESHOLD, 400);
  assert.equal(shouldShowBackToTop(0), false);
  assert.equal(shouldShowBackToTop(400), false);
  assert.equal(shouldShowBackToTop(401), true);
  assert.equal(shouldShowBackToTop(Number.NaN), false);
  assert.equal(resolveScrollBehavior(false), 'smooth');
  assert.equal(resolveScrollBehavior(true), 'auto');

  const calls = [];
  const fakeEl = {
    scrollTop: 520,
    scrollTo: (opts) => calls.push(opts),
  };
  scrollElementToTop(fakeEl, false);
  scrollElementToTop(fakeEl, true);
  assert.deepEqual(calls, [
    { top: 0, behavior: 'smooth' },
    { top: 0, behavior: 'auto' },
  ]);
});

test('再次点击已激活主 Tab 派发且仅触发匹配路径的回顶事件', () => {
  const target = new EventTarget();
  Object.defineProperty(globalThis, 'window', {
    value: target,
    configurable: true,
  });

  try {
    let libraryCalls = 0;
    let shelfCalls = 0;
    const unsubLibrary = subscribeScrollTopEvent('/library', () => { libraryCalls += 1; });
    const unsubShelf = subscribeScrollTopEvent('/shelf', () => { shelfCalls += 1; });

    dispatchScrollTopEvent('/library');
    assert.equal(libraryCalls, 1);
    assert.equal(shelfCalls, 0);

    unsubLibrary();
    unsubShelf();
    dispatchScrollTopEvent('/library');
    assert.equal(libraryCalls, 1);
    assert.equal(APP_SCROLL_TOP_EVENT, 'moke:scroll-top');
  } finally {
    delete globalThis.window;
  }
});

test('browse-state 按 server/offline/user 作用域隔离并支持书架脏标记', () => {
  const store = createBrowseStateStore();
  const scopeA = buildBrowseScopeKey({ serverUrl: 'https://a.test', offlineMode: false, userId: 1 });
  const scopeB = buildBrowseScopeKey({ serverUrl: 'https://b.test', offlineMode: false, userId: 1 });
  const scopeOffline = buildBrowseScopeKey({ serverUrl: 'https://a.test', offlineMode: true, userId: 1 });

  assert.equal(isBrowseScopeMatch(scopeA, scopeA), true);
  assert.equal(isBrowseScopeMatch(scopeA, scopeB), false);
  assert.equal(isBrowseScopeMatch(scopeA, scopeOffline), false);

  store.getState().saveLibrary({
    scopeKey: scopeA,
    activeTab: 'local',
    localQueryKey: 'q1',
    selectedFormat: 'EPUB',
    selectedTag: '小说',
    tagOptions: ['全部', '小说'],
    currentPage: 1,
    books: [{ id: 1 }, { id: 2 }],
    total: 50,
    nextOffset: 30,
    hasMore: true,
    searchQ: '三体',
    localScrollTop: 880,
    networkSources: [],
    selectedSourceId: null,
    categories: [],
    selectedCategoryUrl: null,
    networkBooks: [],
    networkPage: 1,
    networkSearchQ: '',
    networkSearchMode: false,
    networkSearchResults: [],
    onlineScrollTop: 0,
  });

  assert.equal(store.getState().getScopedLibrary(scopeA)?.localScrollTop, 880);
  assert.equal(store.getState().getScopedLibrary(scopeB), null);
  store.getState().updateLibraryScroll('local', 1240);
  assert.equal(store.getState().getScopedLibrary(scopeA)?.localScrollTop, 1240);

  store.getState().saveShelf({
    scopeKey: scopeA,
    books: [{ id: 9 }],
    requiresLogin: false,
    shelfSearchQ: '',
    scrollTop: 450,
    dirty: false,
  });
  store.getState().markShelfDirty();
  assert.equal(store.getState().getScopedShelf(scopeA)?.dirty, true);
  assert.equal(store.getState().getScopedShelf(scopeA)?.scrollTop, 450);

  store.getState().saveSearch({
    scopeKey: scopeA,
    scope: 'library',
    query: '沙丘',
    results: [{ id: 7 }],
    searched: true,
    activeFilter: 'EPUB',
    scrollTop: 320,
  });
  assert.equal(store.getState().getScopedSearch(scopeA)?.query, '沙丘');

  store.getState().saveHistory({
    scopeKey: scopeA,
    activeTab: 'finished',
    historyMap: { finished: [{ id: 5 }] },
    scrollTop: 640,
  });
  assert.equal(store.getState().getScopedHistory(scopeA)?.activeTab, 'finished');

  store.getState().clearAll();
  assert.equal(store.getState().getScopedLibrary(scopeA), null);
  assert.equal(store.getState().getScopedShelf(scopeA), null);
});

test('筛选栏固定开关默认关闭随列表滚动，并接入各大列表页与回顶组件', () => {
  const viewPrefs = read('../src/lib/store/view-prefs.ts');
  const library = read('../src/app/library/page.tsx');
  const shelf = read('../src/app/shelf/page.tsx');
  const search = read('../src/app/search/page.tsx');
  const history = read('../src/app/user/history/page.tsx');
  const detail = read('../src/app/detail/page.tsx');
  const tabBar = read('../src/components/layout/TabBar.tsx');
  const sidebar = read('../src/components/layout/Sidebar.tsx');

  assert.match(viewPrefs, /filterBarPinned:\s*false/);
  assert.match(library, /<FilterPinButton/);
  assert.match(library, /<BackToTopButton/);
  assert.match(library, /filterBarPinned\s*\?\s*'sticky top-0/);
  assert.match(library, /subscribeScrollTopEvent\('\/library'/);

  assert.match(shelf, /<BackToTopButton/);
  assert.match(shelf, /subscribeScrollTopEvent\('\/shelf'/);
  assert.match(shelf, /loadBooks\(\{\s*silent:\s*true\s*\}\)/);

  assert.match(search, /<FilterPinButton/);
  assert.match(search, /<BackToTopButton/);
  assert.match(search, /canRestoreFromSnapshot/);

  assert.match(history, /<BackToTopButton/);
  assert.match(history, /getScopedHistory/);

  assert.match(detail, /markShelfDirty\(\)/);
  assert.match(tabBar, /dispatchScrollTopEvent\(tab\.href\)/);
  assert.match(sidebar, /dispatchScrollTopEvent\(item\.href\)/);
});

test('GitHub Actions 流水线支持手动单独构建 Android APK 并提供安全 debug 签名兜底', () => {
  const workflow = read('../.github/workflows/build-release.yml');
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /default:\s*'android'/);
  assert.match(workflow, /android_debug_sign:/);
  assert.match(workflow, /select-platforms:/);
  assert.match(workflow, /fromJSON\(needs\.select-platforms\.outputs\.matrix\)/);
  assert.match(workflow, /if \[\[ "\$GITHUB_REF" == refs\/tags\/\* \]\]; then[\s\S]*?exit 1/);
  assert.match(workflow, /moke-android-debug-signed\.apk/);
  assert.match(workflow, /moke-android-release\.apk/);
});
