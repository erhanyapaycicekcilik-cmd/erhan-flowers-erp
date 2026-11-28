'use client'

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'

/**
 * Yatay ürün şeridi: belirli aralıklarla bir kart sola kayar, sona gelince başa döner.
 * Fareyle üzerine gelince / dokununca durur, kullanıcı elle kaydırabilir; hareketi azalt tercihinde otomatik kaymaz.
 */
export function AutoScrollRow({ children, intervalMs = 3000, label }: { children: ReactNode; intervalMs?: number; label: string }) {
  const ref = useRef<HTMLUListElement>(null)
  const [paused, setPaused] = useState(false)
  const resumeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const step = useCallback((dir: 1 | -1) => {
    const el = ref.current
    if (!el) return
    const first = el.querySelector('li')
    const gap = parseFloat(getComputedStyle(el).columnGap || '12') || 12
    const w = (first?.getBoundingClientRect().width ?? 180) + gap
    const atEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 4
    const atStart = el.scrollLeft <= 4
    if (dir === 1 && atEnd) el.scrollTo({ left: 0, behavior: 'smooth' })
    else if (dir === -1 && atStart) el.scrollTo({ left: el.scrollWidth, behavior: 'smooth' })
    else el.scrollBy({ left: dir * w, behavior: 'smooth' })
  }, [])

  useEffect(() => {
    if (paused) return
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') step(1)
    }, intervalMs)
    return () => clearInterval(t)
  }, [paused, intervalMs, step])

  // Dokunma / elle kaydırma sonrası birkaç saniye bekle, sonra devam
  const pauseBriefly = () => {
    setPaused(true)
    if (resumeTimer.current) clearTimeout(resumeTimer.current)
    resumeTimer.current = setTimeout(() => setPaused(false), 6000)
  }
  useEffect(() => () => { if (resumeTimer.current) clearTimeout(resumeTimer.current) }, [])

  return (
    <div className="relative" onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}>
      <ul
        ref={ref}
        aria-label={label}
        onTouchStart={pauseBriefly}
        onWheel={pauseBriefly}
        className="flex gap-3 sm:gap-4 overflow-x-auto snap-x snap-mandatory -mx-4 px-4 scroll-px-4 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {children}
      </ul>
      <button
        type="button"
        aria-label="Önceki ürünler"
        onClick={() => { pauseBriefly(); step(-1) }}
        className="hidden md:flex absolute left-0 top-1/3 -translate-x-1/2 h-10 w-10 items-center justify-center rounded-full bg-white/95 shadow-md border border-[#E0DDD4] text-[#1E3A28] hover:bg-white"
      >
        ‹
      </button>
      <button
        type="button"
        aria-label="Sonraki ürünler"
        onClick={() => { pauseBriefly(); step(1) }}
        className="hidden md:flex absolute right-0 top-1/3 translate-x-1/2 h-10 w-10 items-center justify-center rounded-full bg-white/95 shadow-md border border-[#E0DDD4] text-[#1E3A28] hover:bg-white"
      >
        ›
      </button>
    </div>
  )
}
