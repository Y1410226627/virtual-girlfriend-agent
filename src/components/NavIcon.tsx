const paths: Record<string, string> = {
  '/': 'M20 11a8 8 0 0 1-8 8H9l-5 3 1-6a8 8 0 1 1 15-5ZM9 11h.1m3 0h.1m3 0h.1',
  '/groups': 'M15 21v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2M12.5 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM16 3.5a4 4 0 0 1 0 7.2M18 14a5 5 0 0 1 4 5v2',
  '/world': 'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0ZM2.5 12h19M12 2.5c-5 5-5 14 0 19 5-5 5-14 0-19Z',
  '/settings': 'M3 7h5m4 0h9M3 17h10m4 0h4M12 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',
  '/relationship': 'M12 21S2 15 2 8.5A5.5 5.5 0 0 1 12 5a5.5 5.5 0 0 1 10 3.5C22 15 12 21 12 21Z',
  '/memories': 'M12 6C9 4 5 4 2 5v14c3-1 7-1 10 1 3-2 7-2 10-1V5c-3-1-7-1-10 1v14',
  '/story': 'M6 3h13v18H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM4 19q0-2 2-2h13M9 3v8l2.5-2 2.5 2V3',
  '/personality': 'M12 21v-6C5 15 3 11 3 7c5 0 9 3 9 8Zm0-3C12 6 17 3 22 3q0 11-10 12',
  '/intimacy': 'M12 2C9 8 4 10 4 15a8 7 0 0 0 16 0c0-3-1-5-3-7q0 3-2 4c1-4-1-8-3-10ZM9 16q0 3 3 3',
  '/attachment': 'M9 15l6-6M8 10 6 12a4.2 4.2 0 0 0 6 6l2-2m-4-8 2-2a4.2 4.2 0 0 1 6 6l-2 2',
  '/activities': 'M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v3a2 2 0 0 0 0 4v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-3a2 2 0 0 0 0-4ZM15 8v1m0 3v1m0 3v1',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
  '/companions': 'M5 20v-2a6 6 0 0 1 12 0v2M15 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM20 5v6m-3-3h6',
  more: 'M4 5h6v6H4zM14 5h6v6h-6zM4 15h6v6H4zM14 18h6m-3-3v6',
};

export function NavIcon({ href }: { href: string }) {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true"
      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[href]} />
    </svg>
  );
}
