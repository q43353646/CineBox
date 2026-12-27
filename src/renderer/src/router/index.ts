import { createRouter, createWebHashHistory } from 'vue-router'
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
