const routeEvent = 'glovaryn:navigate';

export function restoreLegacyPath() {
  const { pathname, hash, search, origin } = window.location;
  if (pathname !== '/' || !/^#\/(?![/\\])/.test(hash)) return;
  const legacy = new URL(hash.slice(1), origin);
  if (legacy.origin === origin) {
    window.history.replaceState(window.history.state, '', `${legacy.pathname}${legacy.search || search}${legacy.hash}`);
  }
}

export function currentPath() {
  return window.location.pathname.replace(/\/+$/, '') || '/';
}

export function navigate(path: string) {
  const current = window.location;
  if (`${current.pathname}${current.search}${current.hash}` === path) return;
  window.history.pushState(null, '', path);
  window.dispatchEvent(new Event(routeEvent));
}

export function watchNavigation(change: () => void) {
  const events = [routeEvent, 'popstate', 'hashchange'];
  const update = () => { restoreLegacyPath(); change(); };
  const followLink = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href^="/"]') : null;
    if (!link || link.origin !== window.location.origin || (link.target && link.target !== '_self') || link.hasAttribute('download')) return;
    event.preventDefault();
    navigate(`${link.pathname}${link.search}${link.hash}`);
  };

  for (const event of events) window.addEventListener(event, update);
  document.addEventListener('click', followLink);
  return () => {
    for (const event of events) window.removeEventListener(event, update);
    document.removeEventListener('click', followLink);
  };
}
