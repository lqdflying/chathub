import { render, screen } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

import ServerToolStatus from './ServerToolStatus';

vi.stubGlobal('React', React);

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => (key === 'serverTool.success' ? 'Completed successfully.' : 'Failed.'),
  }),
}));

describe('ServerToolStatus', () => {
  it('renders a compact success line', () => {
    render(<ServerToolStatus success />);
    expect(screen.getByText('Completed successfully.')).toBeTruthy();
  });

  it('renders a compact failure line', () => {
    render(<ServerToolStatus success={false} />);
    expect(screen.getByText('Failed.')).toBeTruthy();
  });
});
