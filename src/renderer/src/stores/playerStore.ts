import { defineStore } from 'pinia'
import type { MediaSummary, SourceLine } from '@shared/types'

export interface ActivePlaySession {
  key: string
  title: string
  poster: string
  year?: string
  area?: string
  rating?: string
  typeName?: string
  actors?: string
  director?: string
  description?: string
  doubanId?: string
  lines: SourceLine[]
  initialSourceId?: string
  initialLineIndex?: number
  initialEpisodeIndex?: number
  initialEpisodeName?: string
  initialPositionSec?: number
}

export const usePlayerStore = defineStore('player', {
  state: () => ({
    detailTarget: null as MediaSummary | null,
    session: null as ActivePlaySession | null
  }),

  actions: {
    openDetail(media: MediaSummary) {
      this.detailTarget = { ...media }
    },

    openFromMedia(
      media: MediaSummary,
      options?: {
        initialSourceId?: string
        initialLineIndex?: number
        initialEpisodeIndex?: number
        initialEpisodeName?: string
        initialPositionSec?: number
        presetLines?: SourceLine[]
      }
    ) {
      this.session = {
        key: media.doubanId ? `douban:${media.doubanId}` : media.title,
        title: media.title,
        poster: media.poster,
        year: media.year,
        area: media.area,
        rating: media.rating,
        typeName: media.typeName,
        actors: media.actors,
        director: media.director,
        description: media.description,
        doubanId: media.doubanId,
        lines: options?.presetLines
          ? [...options.presetLines]
          : media.matchedLines
            ? [...media.matchedLines]
            : [],
        initialSourceId: options?.initialSourceId,
        initialLineIndex: options?.initialLineIndex,
        initialEpisodeIndex: options?.initialEpisodeIndex ?? 0,
        initialEpisodeName: options?.initialEpisodeName,
        initialPositionSec: options?.initialPositionSec ?? 0
      }
    },

    setLines(lines: SourceLine[], meta?: Partial<ActivePlaySession>) {
      if (!this.session) return
      this.session.lines = lines
      if (meta) {
        if (!this.session.poster && meta.poster) this.session.poster = meta.poster
        if (!this.session.description && meta.description) this.session.description = meta.description
        if (!this.session.actors && meta.actors) this.session.actors = meta.actors
        if (!this.session.director && meta.director) this.session.director = meta.director
        if (!this.session.year && meta.year) this.session.year = meta.year
      }
    }
  }
})
