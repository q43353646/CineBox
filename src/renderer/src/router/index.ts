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
    { path: '/me', name: 'me', component: () => import('../views/MobileMeView.vue') }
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
