import { useEffect, useState } from "react";

import { fetchSprintRoomUrl } from "./sprintApi";

/**
 * Custom frontend: the sidebar's Sprint Room button opens the dashboard in T3's in-app browser,
 * through the desktop web link coordinator. The address is private, so it comes from the Jira
 * helper's local config (team.json sprintRoomUrl), never from the repo.
 */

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

/** The Sprint Room address from the Jira helper's local config, or null until it answers. */
export function useSprintRoomUrl(): string | null {
  const [url, setUrl] = useState<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the address from the local Jira helper once
  useEffect(() => {
    let cancelled = false;
    fetchSprintRoomUrl().then(
      (value) => {
        if (!cancelled) setUrl(value);
      },
      // No helper means no button; the sprint section explains the helper itself.
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, []);
  return url;
}
