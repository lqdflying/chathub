import { memo, useEffect } from 'react';

import { useChatStore } from '@/store/chat';
import { chatSelectors } from '@/store/chat/selectors';

import BackBottom from './BackBottom';

interface AutoScrollProps {
  atBottom: boolean;
  isScrolling: boolean;
  onScrollToBottom: (type: 'auto' | 'click') => void;
}
const AutoScroll = memo<AutoScrollProps>(({ atBottom, isScrolling, onScrollToBottom }) => {
  const followOutputRevision = useChatStore((s) =>
    chatSelectors.isAIGenerating(s) ? chatSelectors.mainAIFollowOutputRevision(s) : undefined,
  );

  useEffect(() => {
    if (atBottom && followOutputRevision !== undefined && !isScrolling) {
      onScrollToBottom?.('auto');
    }
  }, [atBottom, followOutputRevision, isScrolling, onScrollToBottom]);

  return <BackBottom onScrollToBottom={() => onScrollToBottom('click')} visible={!atBottom} />;
});

export default AutoScroll;
