import { RefObject, createContext, useCallback, useEffect, useRef, useState } from 'react';
import { ListItem, VirtuosoHandle } from 'react-virtuoso';

export const VirtuosoContext = createContext<RefObject<VirtuosoHandle | null> | null>(null);

export interface ListNavigationProps {
  activeIndex: number;
  atBottom: boolean;
  displayIds: string[];
}

// Virtuoso includes offscreen rows in its rendered range. Use its measured offsets
// to track the top of this list without observing or measuring every chat bubble.
export const useListNavigation = () => {
  const [activeIndex, setActiveIndex] = useState(0);
  const scroller = useRef<HTMLElement | null>(null);
  const rows = useRef<ListItem<string>[]>([]);
  const frame = useRef<number | null>(null);

  const scheduleUpdate = useCallback(() => {
    if (frame.current !== null) return;

    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      if (!scroller.current) return;

      const top = scroller.current.scrollTop;
      const first = rows.current.find((row) => row.offset + row.size > top);
      if (first) setActiveIndex(first.index);
    });
  }, []);

  const itemsRendered = useCallback(
    (items: ListItem<string>[]) => {
      rows.current = items;
      scheduleUpdate();
    },
    [scheduleUpdate],
  );

  const scrollerRef = useCallback((element: HTMLElement | Window | null) => {
    scroller.current = element instanceof HTMLElement ? element : null;
  }, []);

  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
    },
    [],
  );

  return { activeIndex, itemsRendered, onScroll: scheduleUpdate, scrollerRef };
};
