import { defineStore } from 'pinia'
import type { AggregatedSearchResult } from '@shared/types'
import { PersistentSearchController, type SearchSessionState } from '@shared/searchController'

let controller: PersistentSearchController | null = null

export const useSearchStore = defineStore('search', {
  state: (): SearchSessionState => ({
    queryInput: '',
    activeQuery: '',
    results: [] as AggregatedSearchResult[],
    searching: false,
    searchedOnce: false,
    progress: { done: 0, total: 0 },
    searchHistory: [] as string[]
  }),

  actions: {
    getController(): PersistentSearchController {
      if (!controller) {
        controller = new PersistentSearchController(
          () => this.$state,
          () => (typeof window !== 'undefined' && window.cinebox ? window.cinebox : null)
        )
      }
      return controller
    },

    ensureSubscribed() {
      this.getController().ensureSubscribed()
    },

    async loadSearchHistory() {
      try {
        this.searchHistory = await window.cinebox.getSearchHistory()
      } catch {
        this.searchHistory = []
      }
    },

    async removeHistoryItem(kw: string) {
      this.searchHistory = await window.cinebox.removeSearchHistory(kw)
    },

    async clearAllHistory() {
      this.searchHistory = await window.cinebox.clearSearchHistory()
    },

    async runSearch(kw?: string, opts?: { incognitoMode?: boolean; force?: boolean }) {
      await this.getController().runSearch(kw, opts)
    }
  }
})
