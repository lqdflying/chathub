import { render, screen } from '@testing-library/react';
import React from 'react';
import { expect, it, vi } from 'vitest';

import TopicHistoryRender from './Render';

vi.stubGlobal('React', React);
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

it('uses the saved status when Topic History is opened in the portal without a body', () => {
  const props = { args: {}, content: '' as const, messageId: 'tool' };
  const { rerender } = render(<TopicHistoryRender {...props} />);
  expect(screen.getByText('serverTool.running')).toBeTruthy();
  rerender(<TopicHistoryRender {...props} pluginState={{ success: false }} />);
  expect(screen.getByText('serverTool.failed')).toBeTruthy();
  rerender(<TopicHistoryRender {...props} pluginState={{ success: true }} />);
  expect(screen.getByText('serverTool.success')).toBeTruthy();
});
