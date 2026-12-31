import { createRouter, createWebHashHistory, type Router } from 'vue-router'
import { resolveMediaExitTarget, resolveNextMediaOrigin } from '@shared/navigationHistory'
import DiscoverView from '../views/DiscoverView.vue'

export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', name: 'discover', component: DiscoverView },
    { path: '/detail', name: 'detail', component: () => import('../views/DetailView.vue') },
    { path: '/search', name: 'search', component: () => import('../views/SearchView.vue') },
    { path: '/player', name: 'player', component: () => import('../views/PlayerView.vue') },
    { path: '/library', name: 'library', component: () => import('../views/LibraryView.vue') },
    { path: '/sources', name: 'sources', component: () => import('../views/SourcesView.vue') },
    { path: '/settings', name: 'settings', component: () => import('../views/SettingsView.vue') },
    { path: '/me', name: 'me', component: () => import('../views/MobileMeView.vue') },
    { path: '/offline', name: 'offline', component: () => import('../views/OfflineCacheView.vue') },
    // 漫画模块路由（/comic/search 统一重定向至聚合搜索页漫画 Tab）
    { path: '/comic', name: 'comicDiscover', component: () => import('../views/ComicDiscoverView.vue') },
    {
      path: '/comic/search',
      name: 'comicSearch',
      redirect: (to) => ({
        path: '/search',
        query: { ...to.query, tab: 'comic' }
      })
    },
    { path: '/comic/detail', name: 'comicDetail', component: () => import('../views/ComicDetailView.vue') },
    { path: '/comic/library', name: 'comicLibrary', component: () => import('../views/ComicLibraryView.vue') },
    { path: '/comic/sources', name: 'comicSources', component: () => import('../views/ComicSourcesView.vue') },
    { path: '/comic/reader', name: 'comicReader', component: () => import('../views/ComicReaderView.vue') }
  ]
})

let lastBrowseOrigin = '/'

router.beforeEach((to, from) => {
  lastBrowseOrigin = resolveNextMediaOrigin(from.fullPath, to.path, lastBrowseOrigin)
})

export function getMediaOriginRoute(): string {
  return resolveMediaExitTarget(lastBrowseOrigin)
}

export function exitMediaView(r: Router = router): void {
  r.replace(getMediaOriginRoute())
}
