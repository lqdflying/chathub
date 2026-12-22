import { ChatInputActionBar } from '@lobehub/ui/chat';
import { memo } from 'react';

import { ActionKeys, actionMap } from '@/features/ChatInput/ActionBar/config';
import { useChatStore } from '@/store/chat';
import { chatSelectors } from '@/store/chat/selectors';

const RenderActionList = ({ dataSource }: { dataSource: ActionKeys[] }) => (
  <>
    {dataSource.map((key) => {
      // @ts-ignore
      const Render = actionMap[key];
      return <Render key={key} />;
    })}
  </>
);

export interface ActionBarProps {
  leftActions: ActionKeys[];
  padding?: number | string;
  rightActions: ActionKeys[];
}

const ActionBar = memo<ActionBarProps>(({ padding = '0 8px', leftActions, rightActions }) => (
  <ChatInputActionBar
    key={useChatStore(chatSelectors.currentChatKey)}
    leftAddons={<RenderActionList dataSource={leftActions} />}
    padding={padding}
    rightAddons={<RenderActionList dataSource={rightActions} />}
  />
));

export default ActionBar;
