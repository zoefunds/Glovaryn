import { refreshActive } from './deployment';

const routeEvent = 'glovaryn:navigate';
const retiredPortfolio = /^\/portfolio\/(?:live|earlier|original|prematch|both-halves|previous-football)\/?$/;

export function restoreLegacyPath() {
  const { pathname, hash, search, origin } = window.location;
  const hashRoute = pathname === '/' && /^#\/(?![/\\])/.test(hash);
  const url = hashRoute ? new URL(hash.slice(1), origin) : window.location;
  if (url.origin !== origin) return;
  const retired = refreshActive && retiredPortfolio.test(url.pathname);
  if (hashRoute || retired) {
    const path = retired ? '/portfolio' : url.pathname;
    window.history.replaceState(window.history.state, '', `${path}${url.search || search}${url.hash}`);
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
