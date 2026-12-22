import { PropsWithChildren, createContext, use } from 'react';
import { Flexbox } from 'react-layout-kit';

import { useChatStore } from '@/store/chat';
import { useSessionStore } from '@/store/session';
import { sessionSelectors } from '@/store/session/selectors';

import { ChatWorkspaceVisible } from '../context/ChatWorkspaceVisible';
import { InPortalThreadContext } from '../context/InPortalThreadContext';

// Standalone message views have no enclosing row to signal interaction.
export const MessageActionsReady = createContext(true);

interface MessageActionsProps extends PropsWithChildren {
  className: string;
  eager: boolean;
  label: string;
}

export const MessageActions = ({ children, className, eager, label }: MessageActionsProps) => {
  const ready = use(MessageActionsReady);
  const inPortal = use(InPortalThreadContext);
  const inThread = useChatStore((s) => !!s.activeThreadId);
  const inGroup = useSessionStore(sessionSelectors.isCurrentSessionGroupSession);
  if (!use(ChatWorkspaceVisible)) return null;
  const visible = ready || eager || inPortal || inThread || inGroup;

  // Reserve the desktop four-button bar so revealing controls never rewraps the message.
  return (
    <Flexbox
      align={'flex-start'}
      aria-label={label}
      className={className}
      role="menubar"
      style={visible ? undefined : { height: 28, width: 100 }}
      tabIndex={visible ? undefined : 0}
    >
      {visible && children}
    </Flexbox>
  );
};
