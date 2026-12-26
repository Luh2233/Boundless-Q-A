const paths = {
  search: 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0ZM16 16l5 5',
  more: 'M4 12a1 1 0 1 0 2 0 1 1 0 1 0-2 0m7 0a1 1 0 1 0 2 0 1 1 0 1 0-2 0m7 0a1 1 0 1 0 2 0 1 1 0 1 0-2 0',
  book: 'M3 5q4-2 9 1 5-3 9-1v14q-5-2-9 1-4-3-9-1zM12 6v14',
  back: 'M20 18v-3a5 5 0 0 0-5-5H4m6 6-6-6 6-6',
  library: 'M4 4v16M8 4v16M12 6v14M16 4l4 15',
  chat: 'M21 11.5a9 8 0 0 1-9 8 10 10 0 0 1-4-.8L3 20l1.5-4.3A7.3 7.3 0 0 1 3 11.5a9 8 0 0 1 18 0ZM8 10h8m-8 4h5',
  folder: 'M3 7V5.5A1.5 1.5 0 0 1 4.5 4H10l2.5 3h7A1.5 1.5 0 0 1 21 8.5v10a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5ZM3 10h18',
  settings: 'M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',
  help: 'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 0 1 19 0ZM9.3 9a2.8 2.8 0 1 1 4 2.6Q12 12.3 12 14m0 2.7v.1',
  down: 'm6 9 6 6 6-6',
  arrow: 'M12 20V4m-7 7 7-7 7 7',
  upload: 'M12 15V3M6.5 8.5 12 3l5.5 5.5M3 15v4a1.5 1.5 0 0 0 1.5 1.5h15A1.5 1.5 0 0 0 21 19v-4',
  minus: 'M5 12h14',
  plus: 'M5 12h14M12 5v14',
  locate: 'M3 9V4h5m8 0h5v5M3 15v5h5m8 0h5v-5M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  close: 'M6 6l12 12M18 6 6 18',
  trash: 'M3 6h18M9 6V3h6v3M5 6l1 14q0 1 1 1h10q1 0 1-1l1-14M10 10v7m4-7v7',
  branch: 'M3 9h6v6H3ZM15 3h6v6h-6Zm0 12h6v6h-6ZM9 12h3m3-6h-3v12h3',
}

export function Icon({ name, size = 18 }: { name: keyof typeof paths; size?: number }) {
  return <svg className={`glyph glyph-${name}`} aria-hidden="true" width={size} height={size} viewBox="0 0 24 24"
    fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
    <path d={paths[name]} />
  </svg>
}
