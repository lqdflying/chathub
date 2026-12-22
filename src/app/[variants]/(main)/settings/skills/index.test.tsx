import { act, render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import SkillsManagement from './index';

vi.stubGlobal('React', React);

const mocks = vi.hoisted(() => ({
  descriptionInputProps: undefined as any,
  editModalProps: undefined as any,
  getSkill: vi.fn(),
  installSkill: vi.fn(),
  installSkillFromUrl: vi.fn(),
  installedSkills: [] as any[],
  instructionsInputProps: undefined as any,
  linkModalProps: undefined as any,
  setSkillToolLinks: vi.fn(),
  parseSkillArchive: vi.fn(),
  registryButtonProps: undefined as any,
  searchInputProps: undefined as any,
  searchRegistry: vi.fn(),
  translate: vi.fn((key: string, options?: { name?: string }) =>
    key === 'skills.unlinkTool' ? 'Unlink ' + options?.name : key,
  ),
  uninstallSkill: vi.fn(),
  updateSkill: vi.fn(),
  uploadProps: undefined as any,
  useFetchSkills: vi.fn(),
}));

const appContext = vi.hoisted(() => ({
  message: { error: vi.fn(), success: vi.fn(), warning: vi.fn() },
  modal: { confirm: vi.fn() },
}));

vi.mock('@lobehub/ui', () => {
  const Empty = Object.assign(() => null, { PRESENTED_IMAGE_SIMPLE: 'simple' });

  return {
    Avatar: () => null,
    Button: (props: any) => {
      if (props.type === 'text') mocks.registryButtonProps = props;
      return (
        <button aria-label={props['aria-label']} disabled={props.disabled} onClick={props.onClick}>
          {props.children}
        </button>
      );
    },
    DraggablePanel: ({ children }: { children?: React.ReactNode }) => children ?? null,
    Empty,
    Input: (props: any) => {
      if (props.placeholder === 'skills.search') mocks.searchInputProps = props;
      if (!props.disabled && !props.placeholder) mocks.descriptionInputProps = props;
      return null;
    },
    TextArea: (props: any) => {
      if (props.maxLength === 1024) mocks.descriptionInputProps = props;
      else mocks.instructionsInputProps = props;
      return null;
    },
  };
});

vi.mock('antd', () => {
  const Form = Object.assign(({ children }: { children?: React.ReactNode }) => children ?? null, {
    Item: ({ children }: { children?: React.ReactNode }) => children ?? null,
  });

  return {
    App: {
      useApp: () => appContext,
    },
    Button: ({ children, icon, size, type, danger, ...props }: any) => (
      <button {...props}>{children}</button>
    ),
    Popover: ({ children, open, onOpenChange, content }: any) => (
      <>
        {React.cloneElement(children, { onClick: () => onOpenChange(!open) })}
        {open && content}
      </>
    ),
    Checkbox: ({ children, checked, onChange }: any) => (
      <label>
        <input type="checkbox" checked={checked} onChange={onChange} />
        {children}
      </label>
    ),
    Form,
    Modal: (props: any) => {
      if (props.title === 'skills.linkTools') mocks.linkModalProps = props;
      if (props.title === 'skills.edit') mocks.editModalProps = props;
      return props.children ?? null;
    },
    Segmented: () => null,
    Skeleton: () => null,
    Tag: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
    Upload: {
      Dragger: (props: any) => {
        mocks.uploadProps = props;
        return props.children ?? null;
      },
    },
  };
});

vi.mock('antd-style', () => ({
  createStyles: () => () => ({ styles: { detail: '' } }),
  useTheme: () => ({ colorBgContainerSecondary: '#fff', colorBorderSecondary: '#ddd' }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mocks.translate }),
}));

vi.mock('react-layout-kit', () => ({
  Center: ({ children }: { children?: React.ReactNode }) => children ?? null,
  Flexbox: ({ children }: { children?: React.ReactNode }) => children ?? null,
}));

vi.mock('@/services/skill', () => ({
  skillService: { getSkill: mocks.getSkill, searchRegistry: mocks.searchRegistry },
}));

vi.mock('@/services/skill/archive', () => ({
  parseSkillArchive: mocks.parseSkillArchive,
}));

vi.mock('@/components/Plugins/PluginAvatar', () => ({ default: () => null }));
vi.mock('@/hooks/useFetchInstalledPlugins', () => ({ useFetchInstalledPlugins: vi.fn() }));
vi.mock('@/store/serverConfig', () => ({
  featureFlagsSelectors: vi.fn(),
  useServerConfigStore: () => ({ enableKnowledgeBase: false, showDalle: true }),
}));
vi.mock('@/store/tool', () => ({
  useToolStore: (select: (s: any) => unknown) =>
    select({
      builtinTools: [
        { identifier: 'lobe-artifacts', manifest: { meta: { title: 'Artifacts' } } },
        { identifier: 'lobe-knowledge-base', manifest: { meta: { title: 'Knowledge' } } },
        { hidden: true, identifier: 'lobe-skill-loader' },
      ],
      installedPlugins: [
        {
          identifier: 'docs',
          manifest: { identifier: 'docs', meta: { title: 'Docs' } },
          runtimeType: 'mcp',
        },
        { identifier: 'legacy', manifest: { identifier: 'legacy' }, runtimeType: 'default' },
      ],
      useFetchSandboxProfiles: vi.fn(),
    }),
}));

vi.mock('@/store/skill', () => {
  return {
    useSkillStore: (selector: (state: any) => unknown) =>
      selector({
        installSkill: mocks.installSkill,
        installSkillFromUrl: mocks.installSkillFromUrl,
        installedSkills: mocks.installedSkills,
        setSkillToolLinks: mocks.setSkillToolLinks,
        uninstallSkill: mocks.uninstallSkill,
        updateSkill: mocks.updateSkill,
        useFetchSkills: mocks.useFetchSkills,
      }),
  };
});

describe('SkillsManagement registry search', () => {
  const registryItem = {
    description: 'Review changes',
    identifier: 'reviewer',
    name: 'Reviewer',
    sourceRef: 'main',
    sourceType: 'registry' as const,
    sourceUrl: 'https://example.com/SKILL.md',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mocks.searchInputProps = undefined;
    mocks.descriptionInputProps = undefined;
    mocks.editModalProps = undefined;
    mocks.installedSkills = [];
    mocks.instructionsInputProps = undefined;
    mocks.uploadProps = undefined;
    mocks.installSkill.mockResolvedValue(undefined);
    mocks.parseSkillArchive.mockResolvedValue({
      bundledResourceCount: 2,
      identifier: 'reviewer',
      instructions: 'skill instructions',
    });
    mocks.registryButtonProps = undefined;
    mocks.searchRegistry.mockResolvedValue({ configured: true, items: [] });
    mocks.updateSkill.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('debounces registry searches and cancels the stale query', async () => {
    render(<SkillsManagement />);

    act(() => mocks.searchInputProps.onChange({ target: { value: 're' } }));
    await act(() => vi.advanceTimersByTimeAsync(200));
    act(() => mocks.searchInputProps.onChange({ target: { value: 'review' } }));
    await act(() => vi.advanceTimersByTimeAsync(299));

    expect(mocks.searchRegistry).not.toHaveBeenCalled();

    await act(() => vi.advanceTimersByTimeAsync(1));

    expect(mocks.searchRegistry).toHaveBeenCalledTimes(1);
    expect(mocks.searchRegistry).toHaveBeenCalledWith('review');
  });

  it('disables registry installs while pending and reports success', async () => {
    let resolveInstall!: () => void;
    const installRequest = new Promise<void>((resolve) => {
      resolveInstall = resolve;
    });
    mocks.installSkillFromUrl.mockReturnValue(installRequest);
    mocks.searchRegistry.mockResolvedValue({ configured: true, items: [registryItem] });
    render(<SkillsManagement />);

    act(() => mocks.searchInputProps.onChange({ target: { value: 'review' } }));
    await act(() => vi.advanceTimersByTimeAsync(300));
    let clickRequest!: Promise<void>;
    act(() => {
      clickRequest = mocks.registryButtonProps.onClick();
    });

    expect(mocks.installSkillFromUrl).toHaveBeenCalledWith({
      expectedIdentifier: 'reviewer',
      sourceRef: 'main',
      sourceType: 'registry',
      sourceUrl: 'https://example.com/SKILL.md',
    });
    expect(mocks.registryButtonProps.disabled).toBe(true);

    await act(async () => {
      resolveInstall();
      await clickRequest;
    });

    expect(appContext.message.success).toHaveBeenCalledWith('skills.installSuccess');
    expect(mocks.registryButtonProps.disabled).toBe(false);
  });

  it('re-enables registry installs and reports an error after failure', async () => {
    mocks.installSkillFromUrl.mockRejectedValue(new Error('Install failed'));
    mocks.searchRegistry.mockResolvedValue({ configured: true, items: [registryItem] });
    render(<SkillsManagement />);

    act(() => mocks.searchInputProps.onChange({ target: { value: 'review' } }));
    await act(() => vi.advanceTimersByTimeAsync(300));
    await act(() => mocks.registryButtonProps.onClick());

    expect(appContext.message.error).toHaveBeenCalledWith('Install failed');
    expect(mocks.registryButtonProps.disabled).toBe(false);
  });

  it('installs a local .skill file and warns when bundled resources are skipped', async () => {
    render(<SkillsManagement mobile />);
    const file = new File(['archive'], 'reviewer.skill');

    await act(() => mocks.uploadProps.beforeUpload(file));

    expect(mocks.parseSkillArchive).toHaveBeenCalledWith(file);
    expect(mocks.installSkill).toHaveBeenCalledWith({
      instructions: 'skill instructions',
      sourceRef: 'reviewer.skill',
      sourceType: 'file',
    });
    expect(mocks.translate).toHaveBeenCalledWith('skills.resourcesSkipped', {
      name: 'reviewer',
      skipped: 2,
    });
    expect(appContext.message.warning).toHaveBeenCalledWith('skills.resourcesSkipped');
  });

  it('keeps the selected preview when the previous skill finishes loading late', async () => {
    const first = {
      identifier: 'first',
      name: 'First',
      description: 'First description',
      sourceType: 'chat',
    };
    const second = {
      identifier: 'second',
      name: 'Second',
      description: 'Second description',
      sourceType: 'chat',
    };
    mocks.installedSkills = [first, second];
    let finishFirst!: (record: unknown) => void;
    mocks.getSkill.mockReturnValueOnce(
      new Promise((resolve) => {
        finishFirst = resolve;
      }),
    );
    mocks.getSkill.mockResolvedValueOnce({ ...second, instructions: 'Second body' });
    render(<SkillsManagement mobile />);
    act(() => screen.getByText('First').closest('button')?.click());
    await act(async () => screen.getByText('Second').closest('button')?.click());
    await act(async () => finishFirst({ ...first, instructions: 'Late body' }));
    expect(screen.getByText('Second body')).toBeTruthy();
    expect(screen.queryByText('Late body')).toBeNull();
  });

  it.each([false, true])(
    'edits links independently from tool and skill content settings (mobile %s)',
    async (mobile) => {
      mocks.installedSkills = [
        {
          identifier: 'reviewer',
          linkedToolIds: ['offline'],
          name: 'Reviewer',
          sourceType: 'file',
        },
      ];
      mocks.getSkill.mockResolvedValue({ ...mocks.installedSkills[0], instructions: 'Body' });
      render(<SkillsManagement mobile={mobile} />);
      await act(async () => screen.getByText('Reviewer').closest('button')?.click());
      expect(screen.getByText('skills.linkedTools')).toBeTruthy();
      const open = () => screen.getByRole('button', { name: 'skills.linkTools' }).click();
      const selectTools = () => screen.getByRole('button', { name: 'skills.selectTools' }).click();
      await act(open);
      expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
      expect(screen.getByRole('button', { name: 'Unlink offline' })).toBeTruthy();
      await act(selectTools);
      expect(screen.getAllByRole('checkbox')).toHaveLength(3);
      const toggle = (name: string) => act(() => screen.getByRole('checkbox', { name }).click());
      await toggle('offline');
      await toggle('Artifacts');
      await toggle('Docs');
      await act(() => mocks.linkModalProps.onCancel());
      expect(mocks.setSkillToolLinks).not.toHaveBeenCalled();
      await act(open);
      await act(selectTools);
      await toggle('offline');
      await toggle('Docs');
      await toggle('Artifacts');
      await act(() => mocks.linkModalProps.onOk());
      expect(mocks.setSkillToolLinks).toHaveBeenCalledWith('reviewer', ['docs', 'lobe-artifacts']);
      expect(mocks.updateSkill).not.toHaveBeenCalled();
    },
  );

  it('unlinks one tool or all links in the dialog and saves only the final draft', async () => {
    const skill = {
      identifier: 'notes',
      linkedToolIds: ['docs', 'lobe-artifacts', 'offline'],
      name: 'Notes',
      sourceType: 'file',
    };
    mocks.installedSkills = [skill];
    mocks.getSkill.mockResolvedValue({ ...skill, instructions: 'Body' });
    render(<SkillsManagement />);
    await act(async () => screen.getByText('Notes').closest('button')?.click());
    const click = (name: string) => act(() => screen.getByRole('button', { name }).click());
    await click('skills.linkTools');
    await click('Unlink Docs');
    expect(screen.queryByRole('button', { name: 'Unlink Docs' })).toBeNull();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    await click('skills.selectTools');
    expect((screen.getByRole('checkbox', { name: 'Docs' }) as HTMLInputElement).checked).toBe(
      false,
    );
    expect((screen.getByRole('checkbox', { name: 'Artifacts' }) as HTMLInputElement).checked).toBe(
      true,
    );
    await click('skills.selectTools');
    await act(() => mocks.linkModalProps.onOk());
    expect(mocks.setSkillToolLinks).toHaveBeenCalledWith('notes', ['lobe-artifacts', 'offline']);

    await click('skills.linkTools');
    await click('skills.unlinkAll');
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
    expect(screen.getByText('skills.noLinkedTools')).toBeTruthy();
    await click('skills.selectTools');
    expect(screen.getAllByRole('checkbox', { checked: false })).toHaveLength(3);
    await act(() => mocks.linkModalProps.onCancel());
    expect(mocks.setSkillToolLinks).toHaveBeenCalledTimes(1);

    await click('skills.linkTools');
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    await click('skills.unlinkAll');
    mocks.setSkillToolLinks.mockRejectedValueOnce(new Error('Save failed'));
    await act(() => mocks.linkModalProps.onOk());
    expect(appContext.message.error).toHaveBeenCalledWith('skills.linkError');
    expect(screen.getByText('skills.noLinkedTools')).toBeTruthy();
    await act(() => mocks.linkModalProps.onOk());
    expect(mocks.setSkillToolLinks).toHaveBeenLastCalledWith('notes', []);
    expect(skill.linkedToolIds).toEqual(['docs', 'lobe-artifacts', 'offline']);
  });

  it('hides the internal hash and updates editable skill fields', async () => {
    mocks.installedSkills = [
      {
        contentHash: '0aa43aabbd8b0fac2da7749a78c7346644742c9ce06c50ecff81a9a66eb70452',
        description: 'Review code.',
        identifier: 'reviewer',
        name: 'Reviewer',
        sourceRef: 'reviewer.skill',
        sourceType: 'file',
      },
    ];
    mocks.getSkill.mockResolvedValue({
      ...mocks.installedSkills[0],
      instructions: 'Review every changed line.',
    });
    const { container } = render(<SkillsManagement />);

    expect(mocks.getSkill).not.toHaveBeenCalled();
    await act(async () => screen.getByText('Reviewer').closest('button')?.click());
    expect(screen.getByText('Review every changed line.').tagName).toBe('PRE');

    expect(container.textContent).not.toContain(mocks.installedSkills[0].contentHash);

    await act(() => screen.getByRole('button', { name: 'skills.edit' }).click());
    act(() => mocks.descriptionInputProps.onChange({ target: { value: 'Updated review.' } }));
    act(() =>
      mocks.instructionsInputProps.onChange({ target: { value: 'Use the updated workflow.' } }),
    );
    await act(() => mocks.editModalProps.onOk());

    expect(mocks.getSkill).toHaveBeenCalledTimes(1);
    expect(mocks.getSkill).toHaveBeenCalledWith('reviewer');
    expect(mocks.updateSkill).toHaveBeenCalledWith({
      description: 'Updated review.',
      identifier: 'reviewer',
      instructions: 'Use the updated workflow.',
    });
    expect(appContext.message.success).toHaveBeenCalledWith('skills.updateSuccess');
  });
});
