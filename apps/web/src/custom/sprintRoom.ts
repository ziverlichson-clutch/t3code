/**
 * Custom frontend: the Sprint Room dashboard (a claude.ai artifact) opens in T3's in-app browser.
 *
 * The desktop web link coordinator owns the "open a web page inside T3" flow: it uses the browser
 * panel of the thread on screen, or starts a scratch thread with a maximized browser. The sidebar
 * button hands its URL to that flow through this tiny request channel.
 */
export const SPRINT_ROOM_URL = "";

type WebLinkListener = (url: string) => void;
const listeners = new Set<WebLinkListener>();

/** The coordinator subscribes while it is ready to open links. */
export function subscribeInAppWebLinkRequests(listener: WebLinkListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Opens the URL inside T3, or in the system browser when no in-app browser is available. */
export function openWebLinkInApp(url: string): void {
  if (listeners.size === 0) {
    window.open(url, "_blank", "noopener");
    return;
  }
  for (const listener of listeners) listener(url);
}
