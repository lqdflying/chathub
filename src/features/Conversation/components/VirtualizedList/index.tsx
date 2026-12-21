'use client';

import {
  ComponentType,
  ReactNode,
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Flexbox } from 'react-layout-kit';
import { ListProps, Virtuoso, VirtuosoHandle } from 'react-virtuoso';

import WideScreenContainer from '@/features/Conversation/components/WideScreenContainer';
import { useChatStore } from '@/store/chat';
import { chatSelectors } from '@/store/chat/selectors';

import { SandboxFileDownloadSync } from '../../SandboxFileDownloads';
import AutoScroll from '../AutoScroll';
import SkeletonList from '../SkeletonList';
import { ListNavigationProps, VirtuosoContext, useListNavigation } from './VirtuosoContext';
import { ENABLE_LIGHT_SCROLL_MARKDOWN, resolveVirtuosoOverscan } from './scrollViewport';
import { useSustainedScrolling } from './useSustainedScrolling';

interface VirtualizedListProps {
  dataSource: string[];
  itemContent: (index: number, data: any, context: any) => ReactNode;
  mobile?: boolean;
  navigation?: ComponentType<ListNavigationProps>;
}

const List = forwardRef<HTMLDivElement, ListProps & { context: { hasNavigation: boolean } }>(
  ({ context, ...props }, ref) => {
    return (
      <Flexbox style={{ paddingInlineEnd: context.hasNavigation ? 32 : undefined }}>
        <WideScreenContainer id={'chatlist-list'} ref={ref} {...props} />
      </Flexbox>
    );
  },
);

const components = { List };
const computeItemKey = (_: number, item: string) => item;

const VirtualizedList = memo<VirtualizedListProps>((props) => {
  const { mobile, dataSource, itemContent, navigation: Navigation } = props;
  const virtuosoRef = useRef<VirtuosoHandle>(null);
  const { activeIndex, ...navigationProps } = useListNavigation();
  const prevDataLengthRef = useRef(dataSource.length);
  const [atBottom, setAtBottom] = useState(true);
  const [isScrolling, setIsScrolling] = useState(false);
  // Hover / layout can flip Virtuoso isScrolling without a wheel gesture.
  // https://github.com/petyosi/react-virtuoso/issues/114
  const lightScroll = useSustainedScrolling(ENABLE_LIGHT_SCROLL_MARKDOWN && isScrolling);
  const context = useMemo(
    () => ({ hasNavigation: !!Navigation, isScrolling: lightScroll }),
    [Navigation, lightScroll],
  );

  const [id, isFirstLoading, isCurrentChatLoaded] = useChatStore((s) => [
    chatSelectors.currentChatKey(s),
    chatSelectors.currentChatLoadingState(s),
    chatSelectors.isCurrentChatLoaded(s),
  ]);

  const getFollowOutput = useCallback(() => {
    const newFollowOutput = dataSource.length > prevDataLengthRef.current ? 'auto' : false;
    prevDataLengthRef.current = dataSource.length;
    return newFollowOutput;
  }, [dataSource.length]);

  const scrollToBottom = useCallback(
    (behavior: 'auto' | 'smooth' = 'smooth') => {
      if (atBottom) return;
      if (!virtuosoRef.current) return;
      virtuosoRef.current.scrollToIndex({ align: 'end', behavior, index: 'LAST' });
    },
    [atBottom],
  );

  useEffect(() => {
    scrollToBottom();
  }, [id]);

  // Desktop: half the visual viewport. Mobile: half, capped at 400px.
  // https://virtuoso.dev/react-virtuoso/
  // https://developer.mozilla.org/en-US/docs/Web/API/Visual_Viewport_API
  const overscan = resolveVirtuosoOverscan(mobile);

  // first time loading or not loaded
  if (isFirstLoading || !isCurrentChatLoaded) return <SkeletonList mobile={mobile} />;

  return (
    <>
      <SandboxFileDownloadSync />
      <VirtuosoContext value={virtuosoRef}>
        <Virtuoso
          atBottomStateChange={setAtBottom}
          atBottomThreshold={50 * (mobile ? 2 : 1)}
          components={components}
          computeItemKey={computeItemKey}
          context={context}
          data={dataSource}
          followOutput={getFollowOutput}
          increaseViewportBy={overscan}
          initialTopMostItemIndex={dataSource?.length - 1}
          isScrolling={setIsScrolling}
          itemContent={itemContent}
          key={id}
          ref={virtuosoRef}
          // https://github.com/petyosi/react-virtuoso/discussions/1083
          skipAnimationFrameInResizeObserver
          {...(Navigation && navigationProps)}
        />
        {Navigation && (
          <Navigation activeIndex={activeIndex} atBottom={atBottom} displayIds={dataSource} />
        )}
        <WideScreenContainer
          onChange={() => {
            if (!atBottom) return;
            setTimeout(scrollToBottom, 100);
          }}
          style={{
            position: 'relative',
          }}
        >
          <AutoScroll
            atBottom={atBottom}
            isScrolling={isScrolling}
            onScrollToBottom={(type) => {
              switch (type) {
                case 'auto': {
                  scrollToBottom();
                  break;
                }
                case 'click': {
                  scrollToBottom('smooth');
                  break;
                }
              }
            }}
          />
        </WideScreenContainer>
      </VirtuosoContext>
    </>
  );
});

export default VirtualizedList;
