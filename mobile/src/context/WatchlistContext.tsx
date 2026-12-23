import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

import type { AssetId } from "@/api/client";
import { useMessages } from "@/context/MessageContext";
import { storage } from "@/storage/storage";
import {
  createOrderedWriter, MAX_WATCHED, parseWatchlist, removeItem, restoreItem, WATCHLIST_KEY, type WatchlistItem,
} from "@/storage/watchlist";
import { tick } from "@/utils/haptics";
import { isSameAsset, shownName } from "@/utils/symbols";

interface WatchlistValue {
  items: readonly WatchlistItem[];
  /** False until the saved list is read; until then nothing can be changed. */
  isReady: boolean;
  isWatched: (asset: AssetId) => boolean;
  add: (asset: AssetId & { name: string }) => void;
  /** Takes it off the list and offers to put it back. */
  remove: (asset: AssetId) => void;
}

const FULL = `Your watchlist is full at ${MAX_WATCHED} assets. Remove one first.`;
const NOT_READ = "Your saved watchlist could not be read. What you add now lasts until you close the app.";
const DAMAGED = "Your saved watchlist was damaged and could not be read, so it starts empty.";
const NOT_SAVED = "This change could not be saved. It lasts until you close the app.";

const write = createOrderedWriter((value) => storage.setItem(WATCHLIST_KEY, value));
const WatchlistContext = createContext<WatchlistValue | null>(null);

export function WatchlistProvider({ children }: { children: React.ReactNode }) {
  const show = useMessages();
  const [items, setItems] = useState<readonly WatchlistItem[]>([]);
  const [isReady, setReady] = useState(false);
  // Two quick taps come before a render, so changes start from here and not from the state.
  const latest = useRef<readonly WatchlistItem[]>([]);
  // A list that could not be read may still be there, so nothing is written over it.
  const maySave = useRef(true);

  useEffect(() => {
    let isActive = true;
    const read = async () => {
      const raw = await storage.getItem(WATCHLIST_KEY).catch(() => undefined);
      if (!isActive) return;
      maySave.current = raw !== undefined;
      if (raw === undefined) show({ text: NOT_READ });
      try {
        latest.current = parseWatchlist(raw ?? null);
      } catch {
        show({ text: DAMAGED });
      }
      setItems(latest.current);
      setReady(true);
    };
    void read();
    return () => { isActive = false; };
  }, [show]);

  const save = useCallback((next: readonly WatchlistItem[]) => {
    latest.current = next;
    setItems(next);
    if (!maySave.current) return;
    write(JSON.stringify(next)).catch(() => show({ text: NOT_SAVED }));
  }, [show]);

  const add = useCallback(({ assetType, symbol, name }: AssetId & { name: string }) => {
    if (latest.current.some((item) => isSameAsset(item, { assetType, symbol }))) return;
    if (latest.current.length >= MAX_WATCHED) {
      show({ text: FULL });
      return;
    }
    tick();
    save([...latest.current, { symbol, name, assetType, addedAt: new Date().toISOString() }]);
    show({ text: `${shownName({ symbol, name })} added to your watchlist.` });
  }, [save, show]);

  const remove = useCallback((asset: AssetId) => {
    const { items: left, removal } = removeItem(latest.current, asset);
    if (!removal) return;
    tick();
    save(left);
    show({
      text: `${shownName(removal.item)} removed from your watchlist.`,
      action: { label: "Undo", run: () => save(restoreItem(latest.current, removal)) },
    });
  }, [save, show]);

  const value = useMemo<WatchlistValue>(() => ({
    items,
    isReady,
    isWatched: (asset) => items.some((item) => isSameAsset(item, asset)),
    add,
    remove,
  }), [items, isReady, add, remove]);
  return <WatchlistContext.Provider value={value}>{children}</WatchlistContext.Provider>;
}

export function useWatchlist(): WatchlistValue {
  const value = useContext(WatchlistContext);
  if (!value) throw new Error("useWatchlist must be used within WatchlistProvider");
  return value;
}
