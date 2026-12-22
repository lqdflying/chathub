'use client';

import { Icon } from '@lobehub/ui';
import { createStyles } from 'antd-style';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { memo, use, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  ListNavigationProps,
  VirtuosoContext,
} from '@/features/Conversation/components/VirtualizedList/VirtuosoContext';
import { ChatStoreState, useChatStore } from '@/store/chat';
import { chatSelectors } from '@/store/chat/selectors';

const useStyles = createStyles(({ css, token }) => ({
  container: css`
    pointer-events: none;

    position: absolute;
    z-index: 1;
    inset-block: 12px;
    inset-inline-end: 12px;

    display: flex;
    align-items: center;
    justify-content: flex-end;

    width: min(300px, 80%);
  `,
  number: css`
    flex: none;
    width: 32px;
    font-variant-numeric: tabular-nums;
    text-align: center;
  `,
  preview: css`
    overflow: hidden;

    padding-inline-end: 8px;

    font-size: 13px;
    text-align: start;
    text-overflow: ellipsis;
    white-space: nowrap;
  `,
  questions: css`
    scrollbar-width: none;

    position: relative;

    overflow-y: auto;
    overscroll-behavior: contain;

    min-height: 0;
  `,
  rail: css`
    pointer-events: auto;

    display: flex;
    flex-direction: column;

    width: 32px;
    max-height: min(60vh, 100%);
    padding-block: 4px;
    border-radius: ${token.borderRadiusLG}px;

    &:hover,
    &:has(:focus-visible) {
      width: 100%;
      background: ${token.colorBgElevated};
      box-shadow: ${token.boxShadowSecondary};
    }

    & > button {
      justify-content: center;
    }

    button {
      cursor: pointer;

      overflow: hidden;
      display: flex;
      flex: none;
      align-items: center;

      width: 100%;
      height: 28px;
      padding: 0;
      border: 0;
      border-radius: ${token.borderRadius}px;

      font: inherit;
      font-size: 12px;
      color: ${token.colorTextSecondary};

      background: none;

      &:focus-visible {
        outline: 2px solid ${token.colorPrimary};
        outline-offset: -2px;
      }

      &:disabled {
        cursor: default;
        color: ${token.colorTextDisabled};
      }

      &[aria-current] {
        font-weight: 600;
        color: ${token.colorPrimary};
        background: ${token.colorPrimaryBg};
      }

      &:hover:enabled {
        color: ${token.colorText};
        background: ${token.colorFillTertiary};
      }
    }
  `,
}));

const selectUserMessages = (state: ChatStoreState) =>
  chatSelectors.activeRawChats(state).filter((message) => message.role === 'user');

const getPreviewText = (content: string) => {
  const text = content?.trim() || '';
  return text.slice(0, 100).replaceAll(/\s+/g, ' ').trimEnd() + (text.length > 100 ? '…' : '');
};

const ChatMinimap = memo<ListNavigationProps>(({ activeIndex, atBottom, displayIds }) => {
  const { t } = useTranslation('chat');
  const { styles } = useStyles();
  const virtuosoRef = use(VirtuosoContext);
  const activeButton = useRef<HTMLButtonElement>(null);
  const [selectedId, setSelectedId] = useState<string>();
  const userMessages = useChatStore(selectUserMessages);

  const questions = useMemo(() => {
    const byId = new Map(userMessages.map((m) => [m.id, m]));

    let number = 0;
    return displayIds.flatMap((id, index) => {
      const message = byId.get(id);
      if (!message) return [];

      const preview = getPreviewText(message.content) || message.fileList?.[0]?.name;
      number += 1;
      const label = t('minimap.jumpToMessage', { index: number });
      return [{ id, index, label, preview }];
    });
  }, [displayIds, t, userMessages]);

  // Several short final turns may share the same maximum scroll position.
  const current = atBottom
    ? questions.findIndex((q) => q.id === selectedId && q.index >= activeIndex)
    : questions.findLastIndex((q) => q.index <= activeIndex);
  const position = atBottom && current < 0 ? questions.length - 1 : current;

  useEffect(() => {
    if (!atBottom) setSelectedId(undefined);
  }, [atBottom]);

  useEffect(() => setSelectedId(undefined), [questions.length]);

  useEffect(() => {
    const button = activeButton.current;
    const list = button?.parentElement;
    if (!button || !list) return;

    if (button.offsetTop < list.scrollTop) list.scrollTop = button.offsetTop;
    else if (button.offsetTop + button.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = button.offsetTop + button.offsetHeight - list.clientHeight;
  }, [position]);

  const jumpToQuestion = (target: number) => {
    const question = questions[target];
    if (!question) return;

    setSelectedId(question.id);
    virtuosoRef?.current?.scrollToIndex({
      align: 'start',
      behavior: 'auto',
      index: question.index,
    });
  };

  if (!questions.length) return null;

  return (
    <div className={styles.container}>
      <div aria-label={t('minimap.questions')} className={styles.rail} role="group">
        <button
          aria-label={t('minimap.previousMessage')}
          disabled={position <= 0}
          onClick={() => jumpToQuestion(position - 1)}
          title={t('minimap.previousMessage')}
          type="button"
        >
          <Icon icon={ChevronUp} size={16} />
        </button>
        <div className={styles.questions}>
          {questions.map(({ id, label, preview }, index) => {
            const active = position === index;
            return (
              <button
                aria-current={active || undefined}
                aria-label={preview ? `${label} · ${preview}` : label}
                key={id}
                onClick={() => jumpToQuestion(index)}
                ref={active ? activeButton : undefined}
                title={preview || label}
                type="button"
              >
                <span className={styles.number}>{index + 1}</span>
                <span className={styles.preview} dir="auto">
                  {preview || label}
                </span>
              </button>
            );
          })}
        </div>
        <button
          aria-label={t('minimap.nextMessage')}
          disabled={position >= questions.length - 1}
          onClick={() => jumpToQuestion(position + 1)}
          title={t('minimap.nextMessage')}
          type="button"
        >
          <Icon icon={ChevronDown} size={16} />
        </button>
      </div>
    </div>
  );
});

export default ChatMinimap;
