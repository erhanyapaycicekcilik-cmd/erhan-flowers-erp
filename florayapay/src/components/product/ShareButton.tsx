'use client'

import { useState } from 'react'

const SITE_URL = 'https://www.erhanflowers.com'

interface Props {
  /** Sitedeki yol, ör. /urun/abc */
  path: string
  title: string
}

/**
 * Ürün bağlantısını paylaş: telefonda sistemin paylaşım menüsü (WhatsApp, Instagram, SMS…),
 * desteklemeyen tarayıcıda bağlantıyı panoya kopyalar. Uygulama içi tarayıcıda / ana ekran uygulamasında
 * adres çubuğu olmadığı için bağlantı ancak buradan alınabiliyor.
 */
export function ShareButton({ path, title }: Props) {
  const [copied, setCopied] = useState(false)
  const url = `${SITE_URL}${path}`

  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
    } catch {
      // Eski tarayıcılar: gizli metin alanıyla kopyala
      const ta = document.createElement('textarea')
      ta.value = url
      ta.setAttribute('readonly', '')
      ta.style.position = 'absolute'
      ta.style.left = '-9999px'
      document.body.appendChild(ta)
      ta.select()
      try { document.execCommand('copy') } catch { /* yok */ }
      document.body.removeChild(ta)
    }
    setCopied(true)
    setTimeout(() => setCopied(false), 2500)
  }

  async function share() {
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({ title, text: title, url })
        return
      } catch (e) {
        // Kullanıcı vazgeçtiyse bir şey yapma; başka hata ise kopyalamaya düş
        if (e instanceof DOMException && e.name === 'AbortError') return
      }
    }
    await copy()
  }

  const wa = `https://wa.me/?text=${encodeURIComponent(`${title}\n${url}`)}`

  return (
    <div className="flex gap-2">
      <button
        type="button"
        onClick={() => void share()}
        className="flex flex-1 items-center justify-center gap-2 rounded-2xl border border-gray-200 bg-white py-3 text-sm font-semibold text-gray-700 transition-all hover:border-gray-400 active:scale-[0.98]"
      >
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="18" cy="5" r="3" /><circle cx="6" cy="12" r="3" /><circle cx="18" cy="19" r="3" />
          <line x1="8.59" y1="13.51" x2="15.42" y2="17.49" /><line x1="15.41" y1="6.51" x2="8.59" y2="10.49" />
        </svg>
        {copied ? 'Bağlantı kopyalandı ✓' : 'Paylaş / Bağlantıyı Kopyala'}
      </button>
      <a
        href={wa}
        target="_blank"
        rel="noopener noreferrer"
        title="WhatsApp'ta paylaş"
        aria-label="WhatsApp'ta paylaş"
        className="flex w-12 items-center justify-center rounded-2xl border border-gray-200 bg-white text-[#25D366] transition-all hover:border-gray-400"
      >
        <svg viewBox="0 0 24 24" className="h-5 w-5 fill-current" aria-hidden="true">
          <path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38a9.9 9.9 0 004.74 1.2h.01c5.46 0 9.91-4.45 9.91-9.91 0-2.65-1.03-5.14-2.9-7.01A9.82 9.82 0 0012.04 2zm5.77 14.07c-.24.68-1.42 1.3-1.96 1.38-.5.07-1.13.1-1.83-.12-.42-.13-.96-.31-1.65-.61-2.9-1.25-4.79-4.17-4.94-4.36-.14-.19-1.18-1.57-1.18-3s.75-2.13 1.01-2.42c.27-.29.58-.36.78-.36h.56c.18 0 .42-.07.66.5.24.58.82 2 .89 2.15.07.15.12.32.02.51-.1.2-.15.32-.29.49-.15.17-.31.38-.44.51-.15.15-.3.31-.13.6.17.29.75 1.24 1.61 2 1.11.99 2.04 1.3 2.33 1.44.29.15.46.12.63-.07.17-.2.73-.85.92-1.14.2-.29.39-.24.66-.15.27.1 1.71.81 2 .96.29.15.49.22.56.34.07.12.07.7-.17 1.38z" />
        </svg>
      </a>
    </div>
  )
}
