'use client'
import { useState, useEffect, useMemo } from 'react'

const TAG_CATEGORIES: Record<string, string[]> = {
  Event: ['haldi', 'mehendi', 'wedding', 'sangeet', 'reception', 'engagement', 'pre wedding'],
  Subject: ['bride', 'groom', 'couple', 'family', 'dance', 'details'],
  Lighting: ['day', 'night', 'sunset', 'indoor', 'outdoor'],
  Location: ['destination', 'local', 'palace', 'resort', 'home'],
  Style: ['colourful', 'candid', 'emotional', 'dramatic', 'editorial', 'hero'],
  Usage: ['deliverables', 'cover']
}

const normTag = (t: string) => String(t || '').trim().toLowerCase()

const getTagCategory = (tag: string): string => {
  const n = normTag(tag)
  for (const [cat, tags] of Object.entries(TAG_CATEGORIES)) {
    if (tags.includes(n)) return cat
  }
  return 'Other'
}

const getMediaKey = (m: any, tab: string) => `${tab}:${m?.id ?? m?.url ?? ''}`

export default function PhotoPickerModal({ onClose, onSelect, onMultiSelect, multiSelect = false }: { onClose: () => void, onSelect: (photo: any) => void, onMultiSelect?: (photos: any[]) => void, multiSelect?: boolean }) {
  const [photos, setPhotos] = useState<any[]>([])
  const [videos, setVideos] = useState<any[]>([])
  const [activeTab, setActiveTab] = useState<'photos' | 'videos'>('photos')
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [selectedTags, setSelectedTags] = useState<string[]>([])
  const [filtersExpanded, setFiltersExpanded] = useState(true)

  const apiFetch = (input: RequestInfo, init: RequestInit = {}) => fetch(input, { credentials: 'include', ...init })

  useEffect(() => {
    Promise.all([
       apiFetch('/api/photos').then(async res => {
         if (!res.ok) throw new Error('Failed to load photos')
         return res.json()
       }),
       apiFetch('/api/videos').then(async res => {
         if (!res.ok) throw new Error('Failed to load videos')
         return res.json()
       })
    ])
      .then(([pData, vData]) => {
         setPhotos(Array.isArray(pData) ? pData : [])
         setVideos(Array.isArray(vData) ? vData : [])
      })
      .catch(() => setLoadError('Could not load media library. Please refresh or retry.'))
      .finally(() => setLoading(false))
  }, [])

  const rawList = activeTab === 'photos' ? photos : videos

  // Total counts per normalized tag in current tab
  const totalTagCounts = useMemo(() => {
    const counts: Record<string, number> = {}
    for (const m of rawList) {
      const seen = new Set<string>()
      for (const raw of m.tags || []) {
        const t = normTag(raw)
        if (t && !seen.has(t)) {
          seen.add(t)
          counts[t] = (counts[t] || 0) + 1
        }
      }
    }
    return counts
  }, [rawList])

  // Categorized tags present on at least 1 item in current tab
  const categorizedTags = useMemo(() => {
    const groups: Array<{ category: string; tags: string[] }> = []
    const assigned = new Set<string>()
    for (const [category, presetTags] of Object.entries(TAG_CATEGORIES)) {
      const present = presetTags.filter(t => (totalTagCounts[t] || 0) > 0)
      present.forEach(t => assigned.add(t))
      if (present.length > 0) groups.push({ category, tags: present })
    }
    const otherTags = Object.keys(totalTagCounts)
      .filter(t => !assigned.has(t) && totalTagCounts[t] > 0)
      .sort()
    if (otherTags.length > 0) groups.push({ category: 'Other', tags: otherTags })
    return groups
  }, [totalTagCounts])

  // Group selected tags by category: OR within a category, AND across categories
  const selectedByCategory = useMemo(() => {
    const map: Record<string, string[]> = {}
    for (const tag of selectedTags) {
      const cat = getTagCategory(tag)
      if (!map[cat]) map[cat] = []
      map[cat].push(tag)
    }
    return map
  }, [selectedTags])

  const matchesSelections = (item: any, byCat: Record<string, string[]>) => {
    const catEntries = Object.entries(byCat)
    if (catEntries.length === 0) return true
    const itemTags = new Set((item.tags || []).map((t: string) => normTag(t)))
    return catEntries.every(([, tags]) => tags.some(t => itemTags.has(t)))
  }

  // Filter media by selected tags
  const currentMedia = useMemo(() => {
    return rawList.filter(m => matchesSelections(m, selectedByCategory))
  }, [rawList, selectedByCategory])

  // Dynamic count per tag given selections in OTHER categories
  const liveTagCounts = useMemo(() => {
    const counts: Record<string, number> = {}
    for (const { category, tags } of categorizedTags) {
      const otherSelections: Record<string, string[]> = {}
      for (const [c, ts] of Object.entries(selectedByCategory)) {
        if (c !== category) otherSelections[c] = ts
      }
      const eligible = rawList.filter(m => matchesSelections(m, otherSelections))
      for (const t of tags) {
        counts[t] = eligible.filter(m => (m.tags || []).some((raw: string) => normTag(raw) === t)).length
      }
    }
    return counts
  }, [categorizedTags, selectedByCategory, rawList])

  const toggleTag = (tag: string) => {
    const n = normTag(tag)
    setSelectedTags(prev =>
      prev.includes(n) ? prev.filter(t => t !== n) : [...prev, n]
    )
  }

  const toggleSelect = (key: string) => {
    setSelected(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const handleConfirm = () => {
    const allItems = [...photos, ...videos]
    const seen = new Set<string>()
    const selectedPhotos = allItems.filter(m => {
      const tab = photos.includes(m) ? 'photos' : 'videos'
      const k = getMediaKey(m, tab)
      if (!selected.has(k) || seen.has(k)) return false
      seen.add(k)
      return true
    })
    if (onMultiSelect) onMultiSelect(selectedPhotos)
    onClose()
  }

  return (
    <div className="fixed inset-0 z-[200] bg-black/80 flex items-center justify-center p-4 backdrop-blur-md animate-in fade-in zoom-in-95 duration-200">
      <div className="bg-white rounded-3xl w-full max-w-5xl h-[85vh] flex flex-col shadow-2xl relative overflow-hidden">
        
        {/* Header */}
        <div className="px-8 py-5 border-b border-neutral-100 flex justify-between items-center bg-white z-10 shrink-0">
          <div>
             <h3 className="font-bold text-xl text-neutral-900 tracking-tight">Select Media</h3>
             <div className="flex gap-6 mt-3">
                <button 
                  onClick={() => { setActiveTab('photos'); setSelected(new Set()); setSelectedTags([]) }} 
                  className={`text-sm font-bold pb-2 uppercase tracking-wider transition-colors ${activeTab === 'photos' ? 'border-b-2 border-emerald-500 text-neutral-900' : 'text-neutral-400 hover:text-neutral-700'}`}
                >
                  Photos ({activeTab === 'photos' ? currentMedia.length : photos.length})
                </button>
                <button 
                  onClick={() => { setActiveTab('videos'); setSelected(new Set()); setSelectedTags([]) }} 
                  className={`text-sm font-bold pb-2 uppercase tracking-wider transition-colors ${activeTab === 'videos' ? 'border-b-2 border-emerald-500 text-neutral-900' : 'text-neutral-400 hover:text-neutral-700'}`}
                >
                  Videos ({activeTab === 'videos' ? currentMedia.length : videos.length})
                </button>
             </div>
          </div>
          <div className="flex items-center gap-3">
            {multiSelect && selected.size > 0 && (
              <button
                onClick={handleConfirm}
                className="px-5 py-2.5 bg-emerald-500 hover:bg-emerald-600 text-white text-sm font-bold uppercase tracking-wider rounded-full transition-all shadow-lg hover:shadow-xl transform hover:-translate-y-0.5"
              >
                Add {selected.size} Photo{selected.size !== 1 ? 's' : ''}
              </button>
            )}
            <button onClick={onClose} className="w-10 h-10 rounded-full bg-neutral-100 text-neutral-500 hover:bg-neutral-200 hover:text-neutral-900 flex items-center justify-center transition focus:outline-none shrink-0 border border-neutral-200 shadow-sm">
               ✕
            </button>
          </div>
        </div>

        {/* Tag Filter Bar (Categorized) */}
        {!loading && categorizedTags.length > 0 && (
          <div className="px-8 py-3.5 border-b border-neutral-100 bg-neutral-50/70 shrink-0 space-y-2.5 max-h-48 overflow-y-auto">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="text-[10px] font-bold uppercase tracking-[0.15em] text-neutral-400">Filters</span>
                <span className="text-[10px] text-neutral-400">(Any within a category, combined across categories)</span>
              </div>
              <div className="flex items-center gap-3">
                {selectedTags.length > 0 && (
                  <button
                    onClick={() => setSelectedTags([])}
                    className="text-xs font-medium text-rose-600 hover:text-rose-700 transition"
                  >
                    ✕ Clear ({selectedTags.length})
                  </button>
                )}
                <button
                  onClick={() => setFiltersExpanded(v => !v)}
                  className="text-xs text-neutral-500 hover:text-neutral-800 underline transition"
                >
                  {filtersExpanded ? 'Hide filters' : 'Show filters'}
                </button>
              </div>
            </div>
            {filtersExpanded && (
              <div className="space-y-2">
                {categorizedTags.map(({ category, tags }) => (
                  <div key={category} className="flex items-start gap-2.5 flex-wrap">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-neutral-500 w-16 pt-1.5 shrink-0">{category}</span>
                    <div className="flex items-center gap-1.5 flex-wrap flex-1">
                      {tags.map(tag => {
                        const isPicked = selectedTags.includes(tag)
                        const count = liveTagCounts[tag] ?? 0
                        return (
                          <button
                            key={tag}
                            onClick={() => toggleTag(tag)}
                            disabled={!isPicked && count === 0}
                            className={`rounded-full border px-2.5 py-0.5 text-xs font-medium transition-all ${
                              isPicked
                                ? 'border-neutral-900 bg-neutral-900 text-white shadow-sm'
                                : count === 0
                                  ? 'border-neutral-200 bg-neutral-100 text-neutral-300 cursor-not-allowed'
                                  : 'border-neutral-200 bg-white text-neutral-600 hover:border-neutral-400 hover:bg-neutral-50'
                            }`}
                          >
                            {tag}
                            <span className={`ml-1 text-[10px] ${isPicked ? 'text-white/60' : count === 0 ? 'text-neutral-300' : 'text-neutral-400'}`}>
                              {count}
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Gallery grid */}
        <div className="p-8 overflow-y-auto flex-1 bg-neutral-50">
          {loading ? (
             <div className="h-full flex flex-col items-center justify-center text-neutral-400">
                <div className="w-8 h-8 border-4 border-neutral-200 border-t-neutral-800 rounded-full animate-spin mb-4" />
                <span className="text-sm font-semibold tracking-wider uppercase">Loading Gallery...</span>
             </div>
          ) : loadError ? (
             <div className="h-full flex flex-col items-center justify-center text-rose-500">
                <span className="text-3xl mb-3">⚠️</span>
                <span className="text-sm font-semibold">{loadError}</span>
             </div>
          ) : currentMedia.length === 0 ? (
             <div className="h-full flex flex-col items-center justify-center text-neutral-400">
                <span className="text-4xl mb-3">{activeTab === 'photos' ? '🖼️' : '🎬'}</span>
                <span className="text-sm font-semibold tracking-wider uppercase">
                  {selectedTags.length > 0 ? 'No media matches selected tags' : `No ${activeTab} Found`}
                </span>
                {selectedTags.length > 0 && (
                  <button
                    onClick={() => setSelectedTags([])}
                    className="mt-3 text-xs text-neutral-500 underline hover:text-neutral-800 transition"
                  >
                    Clear filters
                  </button>
                )}
                {selectedTags.length === 0 && (
                  <span className="text-xs mt-1">Upload what you need from the Admin Dashboard first.</span>
                )}
             </div>
          ) : (
             <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-6">
                {currentMedia.map((m, idx) => {
                   const mediaKey = getMediaKey(m, activeTab)
                   const isSelected = multiSelect && selected.has(mediaKey)
                   return (
                   <div 
                      key={mediaKey || idx} 
                      onClick={() => {
                        if (multiSelect) {
                          toggleSelect(mediaKey)
                        } else {
                          onSelect(m)
                        }
                      }} 
                      className={`cursor-pointer group relative aspect-[4/5] bg-neutral-200 rounded-2xl overflow-hidden shadow-sm hover:shadow-xl transition-all duration-300 transform hover:-translate-y-1 ${
                        isSelected 
                          ? 'ring-4 ring-emerald-500 ring-offset-2' 
                          : 'hover:ring-4 hover:ring-emerald-500/50'
                      }`}
                   >
                      {activeTab === 'videos' ? (
                         <video 
                            src={m.url} 
                            preload="metadata" 
                            muted 
                            loop 
                            playsInline 
                            className="w-full h-full object-cover group-hover:scale-110 transition-transform duration-700 ease-out"
                            onMouseEnter={e => e.currentTarget.play().catch(()=>{})}
                            onMouseLeave={e => {e.currentTarget.pause(); e.currentTarget.currentTime=0;}}
                         />
                      ) : (
                         <img src={m.url} alt="Library Media" className="w-full h-full object-cover group-hover:scale-110 transition-transform duration-700 ease-out" />
                      )}
                      
                      <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-300 pointer-events-none" />
                      
                      <div className="absolute inset-x-0 bottom-0 p-4 opacity-0 group-hover:opacity-100 transition-opacity duration-300 flex justify-between items-end pointer-events-none">
                         <div className="flex gap-1 flex-wrap">
                            {m.tags?.slice(0,2).map((t: string, tIdx: number) => (
                               <span key={tIdx} className="px-2 py-0.5 bg-white/20 backdrop-blur-md rounded text-[9px] text-white font-bold uppercase tracking-widest">{t}</span>
                            ))}
                         </div>
                      </div>
                      {/* Selection indicator */}
                      <div className={`absolute top-3 right-3 transition duration-300 pointer-events-none ${isSelected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`}>
                         <div className={`w-8 h-8 rounded-full flex items-center justify-center shadow-lg transition-all ${
                           isSelected 
                             ? 'bg-emerald-500 text-white scale-100' 
                             : 'bg-white/80 text-neutral-400 scale-50 group-hover:scale-100'
                         }`}>
                           {isSelected ? '✓' : ''}
                         </div>
                      </div>
                      {activeTab === 'videos' && (
                         <div className="absolute top-3 left-3 bg-black/60 backdrop-blur-md rounded-md px-2 py-1 flex items-center gap-1 opacity-70 group-hover:opacity-0 pointer-events-none transition-opacity">
                            <span className="w-1.5 h-1.5 bg-white rounded-full animate-pulse" />
                            <span className="text-[8px] text-white font-bold uppercase tracking-widest">Video</span>
                         </div>
                      )}
                   </div>
                )})}
             </div>
          )}
        </div>

        {/* Bottom bar for multi-select */}
        {multiSelect && selected.size > 0 && (
          <div className="px-8 py-4 border-t border-neutral-100 bg-white flex justify-between items-center shrink-0">
            <span className="text-sm text-neutral-500">
              <span className="font-bold text-neutral-900">{selected.size}</span> photo{selected.size !== 1 ? 's' : ''} selected
            </span>
            <div className="flex gap-3">
              <button
                onClick={() => setSelected(new Set())}
                className="px-4 py-2 text-sm font-semibold text-neutral-500 hover:text-neutral-900 transition"
              >
                Clear
              </button>
              <button
                onClick={handleConfirm}
                className="px-6 py-2.5 bg-emerald-500 hover:bg-emerald-600 text-white text-sm font-bold uppercase tracking-wider rounded-full transition-all shadow-lg"
              >
                Add {selected.size} Photo{selected.size !== 1 ? 's' : ''}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
