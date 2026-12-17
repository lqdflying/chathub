import type { BuiltinRenderProps } from '@lobechat/types';

import ServerToolStatus from '@/features/Conversation/Messages/Assistant/Tool/Render/ServerToolStatus';

const TopicHistoryRender = ({
  content,
  pluginError,
  pluginState,
}: BuiltinRenderProps<{ error?: string } | ''>) => {
  const failed = pluginError || (content && content.error) || pluginState?.success === false;
  return (
    <ServerToolStatus
      loading={!content && !failed && pluginState?.success !== true}
      success={!failed}
    />
  );
};

export default TopicHistoryRender;
