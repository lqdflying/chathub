import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App, ConfigProvider } from 'antd';
import React, { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import LinkTools from './LinkTools';

vi.stubGlobal('React', React);
const save = vi.hoisted(() => vi.fn());
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/hooks/useFetchInstalledPlugins', () => ({ useFetchInstalledPlugins: vi.fn() }));
vi.mock('@/store/serverConfig', () => ({
  featureFlagsSelectors: vi.fn(),
  useServerConfigStore: () => ({}),
}));
vi.mock('@/store/skill', () => ({ useSkillStore: () => save }));
vi.mock('@/store/tool', () => ({
  useToolStore: () => [[], [], vi.fn()],
}));

const skill = {
  contentHash: 'v1',
  createdAt: new Date(0),
  description: 'Review code.',
  identifier: 'reviewer',
  linkedToolIds: ['docs'],
  name: 'Reviewer',
  sourceType: 'file' as const,
  updatedAt: new Date(0),
};

function Dialog() {
  const [open, setOpen] = useState(true);
  return open ? <LinkTools onClose={() => setOpen(false)} skill={skill} /> : null;
}

function openDialog() {
  render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <App>
        <Dialog />
      </App>
    </ConfigProvider>,
  );
  return screen.getByRole('button', { name: 'skills.selectTools' });
}

const escape = () => fireEvent.keyDown(document.activeElement!, { key: 'Escape', keyCode: 27 });

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it('closes the picker before the dialog when activation leaves focus on Cancel', async () => {
  const trigger = openDialog();
  const cancel = screen.getByRole('button', { name: 'Cancel' });
  cancel.focus();
  fireEvent.click(trigger);
  await screen.findByRole('checkbox', { name: 'docs' });
  expect(document.activeElement).toBe(cancel);

  escape();
  await waitFor(() => expect(trigger.getAttribute('aria-expanded')).toBe('false'));
  expect(screen.getByRole('dialog')).toBeTruthy();
  expect(document.activeElement).toBe(trigger);
  escape();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(save).not.toHaveBeenCalled();
});

it.each(['skills.unlinkTool', 'skills.unlinkAll'])(
  'keeps Escape available after %s removes the focused control',
  (name) => {
    const trigger = openDialog();
    const unlink = screen.getByRole('button', { name });
    unlink.focus();
    fireEvent.click(unlink);
    expect(screen.queryByRole('listitem')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    escape();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(save).not.toHaveBeenCalled();
  },
);
