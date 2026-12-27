import type { CineBoxApi } from '../../../preload/index'

declare global {
  interface Window {
    cinebox: CineBoxApi
  }
}

export {}
