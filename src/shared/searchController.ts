import type { AggregatedSearchResult, SearchChunkEvent, SearchProgressEvent } from './types'

export interface SearchBackendBridge {
  onSearchProgress: (cb: (ev: SearchProgressEvent) => void) => () => void
  onSearchChunk: (cb: (ev: SearchChunkEvent) => void) => () => void
  searchAll: (keyword: string) => Promise<AggregatedSearchResult[]>
  getSearchHistory: () => Promise<string[]>
  addSearchHistory: (keyword: string) => Promise<string[]>
  removeSearchHistory: (keyword: string) => Promise<string[]>
  clearSearchHistory: () => Promise<string[]>
}

export interface SearchSessionState {
  queryInput: string
  activeQuery: string
  results: AggregatedSearchResult[]
  searching: boolean
  searchedOnce: boolean
  progress: { done: number; total: number }
  searchHistory: string[]
}

/**
 * 脱离页面组件生命周期的全局持续搜索控制器：
 * 搜索进行中离开搜索页进入视频播放时，后台流式归并不中断，返回后完整呈现所有源。
 */
export class PersistentSearchController {
  private subscribed = false
  private runToken = 0

  constructor(
    private readonly getState: () => SearchSessionState,
    private readonly getBridge: () => SearchBackendBridge | null
  ) {}

  ensureSubscribed(): void {
    if (this.subscribed) return
    const bridge = this.getBridge()
    if (!bridge) return
    this.subscribed = true

    bridge.onSearchProgress((ev) => {
      const st = this.getState()
      if (ev.query === st.activeQuery) {
        st.progress = { done: ev.doneSources, total: ev.totalSources }
      }
    })

    bridge.onSearchChunk((ev) => {
      const st = this.getState()
      if (ev.query !== st.activeQuery) return
      if (Array.isArray(ev.results)) {
        st.results = ev.results
      }
      if (ev.done) {
        st.searching = false
      }
    })
  }

  async runSearch(kw?: string, opts?: { incognitoMode?: boolean; force?: boolean }): Promise<void> {
    this.ensureSubscribed()
    const bridge = this.getBridge()
    const st = this.getState()
    const target = (kw ?? st.queryInput).trim()
    if (!target || !bridge) return

    // 同一关键词正在后台持续搜索且非强制重搜时，不中断已有搜索流
    if (!opts?.force && st.searching && st.activeQuery === target) {
      st.queryInput = target
      return
    }

    const token = ++this.runToken
    st.queryInput = target
    st.activeQuery = target
    st.searching = true
    st.searchedOnce = true
    st.results = []
    st.progress = { done: 0, total: 0 }

    if (!opts?.incognitoMode) {
      bridge
        .addSearchHistory(target)
        .then((list) => {
          this.getState().searchHistory = list
        })
        .catch(() => {})
    }

    try {
      const finalResults = await bridge.searchAll(target)
      const cur = this.getState()
      if (token === this.runToken && cur.activeQuery === target) {
        cur.results = finalResults
      }
    } finally {
      const cur = this.getState()
      if (token === this.runToken && cur.activeQuery === target) {
        cur.searching = false
      }
    }
  }
}
