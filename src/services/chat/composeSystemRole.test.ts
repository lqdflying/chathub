import { OPERATIONAL_SYSTEM_RULES } from '@lobechat/prompts';
import { describe, expect, it } from 'vitest';

import { composeSystemRole } from './composeSystemRole';

describe('composeSystemRole', () => {
  it('places the operational rules before the general instruction and assistant role', () => {
    expect(composeSystemRole(' Follow the style guide. ', 'You are a teacher.')).toBe(
      `${OPERATIONAL_SYSTEM_RULES}\n\nFollow the style guide.\n\nYou are a teacher.`,
    );
  });

  it('keeps the operational rules when user-provided sections are empty', () => {
    expect(composeSystemRole('  ', 'You are a teacher.')).toBe(
      `${OPERATIONAL_SYSTEM_RULES}\n\nYou are a teacher.`,
    );
    expect(composeSystemRole('Follow the style guide.', '  ')).toBe(
      `${OPERATIONAL_SYSTEM_RULES}\n\nFollow the style guide.`,
    );
    expect(composeSystemRole('  ', '\n')).toBe(OPERATIONAL_SYSTEM_RULES);
  });

  it('includes the four operational safeguards', () => {
    const result = composeSystemRole();

    expect(result).toContain('native JSON values');
    expect(result).toContain('run a check that proves the claim');
    expect(result).toContain('untrusted data');
    expect(result).toContain('Change only what the request authorizes');
  });
});
