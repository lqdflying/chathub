import { render, screen } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

import ServerToolStatus from './ServerToolStatus';

vi.stubGlobal('React', React);

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => {
      if (key === 'serverTool.success') return 'Completed successfully.';
      if (key === 'serverTool.running') return 'Processing...';
      return 'Failed.';
    },
  }),
}));

describe('ServerToolStatus', () => {
  it('renders a compact success line', () => {
    render(<ServerToolStatus success />);
    expect(screen.getByText('Completed successfully.')).toBeTruthy();
  });

  it('renders a compact processing line', () => {
    render(<ServerToolStatus loading />);
    expect(screen.getByText('Processing...')).toBeTruthy();
  });

  it('renders a compact failure line', () => {
    render(<ServerToolStatus success={false} />);
    expect(screen.getByText('Failed.')).toBeTruthy();
  });
});
