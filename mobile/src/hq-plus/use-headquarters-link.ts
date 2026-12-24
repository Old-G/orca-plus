import { useState } from 'react'
import { linkedOverviewWork } from './mobile-headquarters-overview-model'

export type HqpLayout = 'feed' | 'map' | 'headquarters' | 'board' | 'work'

// A work link opens Board in All. Only carry its marker into the room that still owns it.
export function useHeadquartersLink(initialWorkId: string | null) {
  const [linkWork, setLinkWork] = useState(initialWorkId)
  const [recentLink, setRecentLink] = useState<string | null>(null)
  const clearLink = () => {
    setLinkWork(null)
    setRecentLink(null)
  }
  const leaveLink = (snapshot: unknown, room: string | null) => {
    if (linkWork) {
      setRecentLink(linkedOverviewWork(snapshot, room, linkWork))
      setLinkWork(null)
    }
  }
  return { linkWork, recentLink, clearLink, leaveLink }
}
