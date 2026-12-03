import { Form } from '@lobehub/ui';
import type { FormItemProps } from '@lobehub/ui';
import isEqual from 'fast-deep-equal';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useAgentStore } from '@/store/agent';
import { agentChatConfigSelectors, agentSelectors } from '@/store/agent/selectors';
import { aiModelSelectors, useAiInfraStore } from '@/store/aiInfra';

import StepfunReasoningEffortSlider from '../StepfunReasoningEffortSlider';

/** StepFun-only extended options (step-5 reasoning effort). */
const StepfunOptions = memo(() => {
  const { t } = useTranslation('chat');

  const [model, provider, updateAgentChatConfig] = useAgentStore((s) => [
    agentSelectors.currentAgentModel(s),
    agentSelectors.currentAgentModelProvider(s),
    s.updateAgentChatConfig,
  ]);

  const config = useAgentStore(agentChatConfigSelectors.currentChatConfig, isEqual);
  const modelExtendParams = useAiInfraStore(aiModelSelectors.modelExtendParams(model, provider));
  const extendParams = modelExtendParams ?? [];

  const items = useMemo(() => {
    const result: FormItemProps[] = [];

    if (extendParams.includes('stepfunReasoningEffort')) {
      result.push({
        children: <StepfunReasoningEffortSlider />,
        label: t('extendParams.stepfunReasoningEffort.title'),
        layout: 'vertical',
        minWidth: 0,
        name: 'stepfunReasoningEffort',
        style: { minWidth: 0, overflow: 'visible', paddingBottom: 0 },
      });
    }

    return result;
  }, [extendParams, t]);

  return (
    <Form
      initialValues={config}
      items={items}
      itemsType={'flat'}
      onValuesChange={async (_, values) => {
        await updateAgentChatConfig(values);
      }}
      size={'small'}
      style={{
        boxSizing: 'border-box',
        fontSize: 12,
        maxHeight: 320,
        maxWidth: 292,
        overflowX: 'hidden',
        overflowY: 'auto' as const,
        paddingInline: 12,
        width: 292,
      }}
      variant={'borderless'}
    />
  );
});

StepfunOptions.displayName = 'StepfunOptions';

export default StepfunOptions;
