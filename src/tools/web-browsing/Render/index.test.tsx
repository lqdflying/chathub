import { render, screen } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

import WebBrowsing from './index';

vi.stubGlobal('React', React);

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => {
      if (key === 'webBrowsing.success') return 'Online search completed successfully.';
      if (key === 'webBrowsing.failed') return 'Online search failed.';
      return key;
    },
  }),
}));

describe('WebBrowsing', () => {
  it('renders only a compact success line', () => {
    render(
      <WebBrowsing
        args={{ url: 'https://example.com/private' }}
        content="full page content"
        messageId="message-1"
        pluginState={{ success: true }}
      />,
    );

    expect(screen.getByText('Online search completed successfully.')).toBeTruthy();
    expect(screen.queryByText('https://example.com/private')).toBeNull();
    expect(screen.queryByText('full page content')).toBeNull();
  });

  it('renders only a compact failure line', () => {
    render(
      <WebBrowsing
        args={{}}
        content=""
        messageId="message-1"
        pluginError={{ message: 'upstream failed' }}
        pluginState={{ success: false }}
      />,
    );

    expect(screen.getByText('Online search failed.')).toBeTruthy();
    expect(screen.queryByText('upstream failed')).toBeNull();
  });
});
