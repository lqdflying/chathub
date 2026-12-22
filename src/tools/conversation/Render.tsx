'use client';

import type { BuiltinRenderProps } from '@lobechat/types';
import { Button, Checkbox, Input, Modal, Progress, Radio, Tag, Typography, theme } from 'antd';
import { CheckCircle2, Circle, CircleDot } from 'lucide-react';
import { use, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Flexbox } from 'react-layout-kit';

import ServerToolStatus from '@/features/Conversation/Messages/Assistant/Tool/Render/ServerToolStatus';
import { ChatWorkspaceVisible } from '@/features/Conversation/context/ChatWorkspaceVisible';
import { conversationToolsService } from '@/services/conversationTools';
import { useChatStore } from '@/store/chat';
import { chatSelectors } from '@/store/chat/selectors';
import { decideConversationTool } from '@/store/chat/slices/plugin/action';
import { currentToolParent } from '@/store/chat/utils/toolTurn';

import { InstructionDiff } from '../InstructionDiff';
import { KnowledgeIdentifier } from '../knowledge/model';
import { AskUserIdentifier, RoleIdentifier } from './index';
import {
  type Answer,
  type DecisionInput,
  type Question,
  askArgs,
  isWaitingForUser,
  readConversationResult,
} from './schema';

type PendingProps = Pick<DecisionInput, 'messageId' | 'proposalHash'>;
const useDecision = (request: PendingProps) => {
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const save = async (decision: DecisionInput['decision']) => {
    setSaving(true);
    setFailed(false);
    try {
      await decideConversationTool(useChatStore.getState, { ...request, decision });
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };
  return { failed, save, saving };
};

const ChangeProposal = ({
  messageId,
  proposalHash,
  knowledge,
}: PendingProps & { knowledge: boolean }) => {
  const { t } = useTranslation('tool');
  const { failed, save, saving } = useDecision({ messageId, proposalHash });
  const [preview, setPreview] = useState<{
    id: string;
    instructions?: string | null;
    proposed: string;
    title?: string | null;
  }>();
  const [stale, setStale] = useState(false);
  useEffect(() => {
    let active = true;
    const request = knowledge
      ? conversationToolsService
          .previewKnowledge(messageId, proposalHash)
          .then((p) => ({ id: p.api, instructions: p.before, proposed: p.after, title: p.api }))
      : conversationToolsService.previewRole(messageId, proposalHash);
    void request
      .then((value) => {
        if (active) setPreview(value);
      })
      .catch(() => {
        if (active) setStale(true);
      });
    return () => {
      active = false;
    };
  }, [messageId, proposalHash, knowledge]);
  return (
    <Flexbox gap={12}>
      {preview && (
        <>
          <Typography.Text strong>
            {knowledge
              ? preview.title
              : t('conversationTools.editRole', { name: preview.title || preview.id })}
          </Typography.Text>
          <InstructionDiff after={preview.proposed} before={preview.instructions ?? ''} />
          {!knowledge && (
            <Typography.Text type="secondary">{t('conversationTools.roleScope')}</Typography.Text>
          )}
        </>
      )}
      {(stale || failed) && (
        <Typography.Text role="alert" type="danger">
          {t(
            stale
              ? knowledge
                ? 'conversationTools.knowledgeStale'
                : 'conversationTools.stale'
              : 'conversationTools.failed',
          )}
        </Typography.Text>
      )}
      <Flexbox gap={8} horizontal style={{ flexWrap: 'wrap' }}>
        <Button
          disabled={!preview || saving}
          onClick={() => save({ action: 'approve' })}
          type="primary"
        >
          {t('conversationTools.approve')}
        </Button>
        <Button disabled={saving} onClick={() => save({ action: 'reject' })}>
          {t('skillLoader.reject')}
        </Button>
      </Flexbox>
    </Flexbox>
  );
};

const Questions = ({
  messageId,
  proposalHash,
  questions,
}: PendingProps & { questions: Question[] }) => {
  const { t } = useTranslation('tool');
  const { failed, save, saving } = useDecision({ messageId, proposalHash });
  const [answers, setAnswers] = useState<Answer[]>(() => questions.map(() => ({ choices: [] })));
  const [open, setOpen] = useState<boolean>();
  const autoOpen = useChatStore((state) => {
    const rows = chatSelectors.activeRawChats(state);
    const threadId = state.portalThreadId ?? state.activeThreadId ?? null;
    // Open only one pending question card, even if several members asked at once.
    return (
      rows.find(
        (item) =>
          item.role === 'tool' &&
          (item.threadId ?? null) === threadId &&
          item.plugin?.identifier === AskUserIdentifier &&
          isWaitingForUser(AskUserIdentifier, item.content) &&
          currentToolParent(rows, item),
      )?.id === messageId
    );
  });
  const change = (index: number, patch: Partial<Answer>) =>
    setAnswers((previous) => previous.map((a, i) => (i === index ? { ...a, ...patch } : a)));
  const ready = answers.every((a) => a.choices.length || a.text?.trim());
  if (!use(ChatWorkspaceVisible)) return null;
  return (
    <>
      <Flexbox gap={8}>
        <Typography.Text strong>{t('conversationTools.waiting')}</Typography.Text>
        {questions.map(({ question }, index) => (
          <Typography.Text key={index}>{question}</Typography.Text>
        ))}
        <Button onClick={() => setOpen(true)} style={{ alignSelf: 'flex-start' }}>
          {t('conversationTools.answer')}
        </Button>
      </Flexbox>
      <Modal
        footer={
          <Flexbox gap={8} horizontal justify="flex-end">
            <Button disabled={saving} onClick={() => save({ action: 'skip' })}>
              {t('conversationTools.skip')}
            </Button>
            <Button
              disabled={!ready || saving}
              loading={saving}
              onClick={() =>
                save({
                  action: 'submit',
                  answers: answers.map(({ choices, text }) => ({
                    choices,
                    text: text?.trim() || undefined,
                  })),
                })
              }
              type="primary"
            >
              {t('conversationTools.submit')}
            </Button>
          </Flexbox>
        }
        onCancel={() => setOpen(false)}
        open={open ?? autoOpen}
        styles={{ body: { maxHeight: '65dvh', overflowY: 'auto', paddingInline: 4 } }}
        title={t('conversationTools.answer')}
      >
        <Flexbox gap={20} style={{ paddingBlock: 8 }}>
          {questions.map(({ question, options = [], multiple, recommended }, i) => {
            const { choices, text } = answers[i];
            return (
              <fieldset
                disabled={saving}
                key={i}
                style={{ border: 0, margin: 0, minWidth: 0, padding: 0 }}
              >
                <legend
                  style={{
                    fontSize: 'inherit',
                    fontWeight: 600,
                    overflowWrap: 'anywhere',
                    whiteSpace: 'pre-wrap',
                  }}
                >
                  {questions.length > 1 && i + 1 + '. '}
                  {question}
                </legend>
                <Flexbox gap={8}>
                  {multiple && options.length > 0 && (
                    <Typography.Text type="secondary">
                      {t('conversationTools.multiple')}
                    </Typography.Text>
                  )}
                  {options.map((option) => {
                    const label = (
                      <>
                        {option}{' '}
                        {recommended === option && (
                          <Tag color="blue">{t('conversationTools.recommended')}</Tag>
                        )}
                      </>
                    );
                    return multiple ? (
                      <Checkbox
                        checked={choices.includes(option)}
                        key={option}
                        onChange={(e) =>
                          change(i, {
                            choices: e.target.checked
                              ? [...choices, option]
                              : choices.filter((x) => x !== option),
                          })
                        }
                      >
                        {label}
                      </Checkbox>
                    ) : (
                      <Radio
                        checked={choices.includes(option)}
                        key={option}
                        name={messageId + '-' + i}
                        onChange={() => change(i, { choices: [option], text: undefined })}
                      >
                        {label}
                      </Radio>
                    );
                  })}
                  <Input.TextArea
                    aria-label={question}
                    autoSize={{ maxRows: 6, minRows: 2 }}
                    maxLength={4000}
                    onChange={(e) =>
                      change(i, {
                        text: e.target.value || undefined,
                        ...(!multiple && e.target.value && { choices: [] }),
                      })
                    }
                    placeholder={t('conversationTools.custom')}
                    value={text ?? ''}
                  />
                </Flexbox>
              </fieldset>
            );
          })}
          {failed && (
            <Typography.Text role="alert" type="danger">
              {t('conversationTools.failed')}
            </Typography.Text>
          )}
        </Flexbox>
      </Modal>
    </>
  );
};

const ConversationRender = ({
  apiName,
  args,
  content,
  identifier,
  messageId,
}: BuiltinRenderProps<unknown>) => {
  const { t } = useTranslation('tool');
  const { token } = theme.useToken();
  const result = readConversationResult(identifier ?? '', content);
  if (!result && identifier === KnowledgeIdentifier) return <ServerToolStatus success />;
  if (!result || 'error' in result)
    return (
      <Typography.Text type="danger">
        {identifier === KnowledgeIdentifier && apiName && <strong>{apiName} · </strong>}
        {result?.error ?? t('conversationTools.failed')}
      </Typography.Text>
    );
  const card = {
    border: '1px solid ' + token.colorBorderSecondary,
    borderRadius: token.borderRadiusLG,
    overflowWrap: 'anywhere' as const,
    padding: 16,
  };
  if ('todos' in result) {
    const done = result.todos.filter((row) => row.status === 'completed').length;
    const total = result.todos.length;
    return (
      <Flexbox gap={8} style={card}>
        <Typography.Text strong>{t('conversationTools.progress', { done, total })}</Typography.Text>
        <Progress percent={Math.round((done * 100) / total)} showInfo={false} size="small" />
        {result.todos.map(({ status, task }, index) => {
          const Icon = { completed: CheckCircle2, in_progress: CircleDot, pending: Circle }[status];
          return (
            <Flexbox align="flex-start" gap={8} horizontal key={index}>
              <Icon
                aria-label={t(`conversationTools.${status}`)}
                color={
                  {
                    completed: token.colorSuccess,
                    in_progress: token.colorPrimary,
                    pending: token.colorTextTertiary,
                  }[status]
                }
                size={16}
                style={{ flexShrink: 0, marginTop: 3 }}
              />
              <Typography.Text delete={status === 'completed'} strong={status === 'in_progress'}>
                {task}
              </Typography.Text>
            </Flexbox>
          );
        })}
      </Flexbox>
    );
  }
  const form = askArgs.safeParse(args);
  if (result.status === 'pending') {
    const props = { messageId, proposalHash: result.proposalHash };
    return (
      <Flexbox key={messageId + result.proposalHash} style={card}>
        {identifier === RoleIdentifier || identifier === KnowledgeIdentifier ? (
          <ChangeProposal {...props} knowledge={identifier === KnowledgeIdentifier} />
        ) : form.success ? (
          <Questions {...props} questions={form.data.questions} />
        ) : (
          t('conversationTools.failed')
        )}
      </Flexbox>
    );
  }
  const receipt = () => {
    if (identifier !== KnowledgeIdentifier) return t(`conversationTools.${result.status}`);
    if (result.status === 'rejected') return t('conversationTools.knowledgeRejected');
    if (apiName === 'kb_create') return t('conversationTools.knowledgeCreated');
    if (apiName === 'kb_attach') return t('conversationTools.knowledgeAttached');
    if (apiName === 'kb_delete') return t('conversationTools.knowledgeTrashed');
    if (apiName === 'kb_update') return t('conversationTools.knowledgeUpdated');
    return t('conversationTools.knowledgeApproved');
  };
  return (
    <Flexbox gap={8} style={card}>
      <Typography.Text strong>{receipt()}</Typography.Text>
      {identifier === AskUserIdentifier &&
        form.success &&
        form.data.questions.map(({ question }, i) => {
          const answer = result.status === 'answered' ? result.answers[i] : undefined;
          return (
            <Flexbox gap={4} key={i}>
              <Typography.Text type="secondary">{question}</Typography.Text>
              {answer && (
                <Typography.Text style={{ whiteSpace: 'pre-wrap' }}>
                  {[...answer.choices, answer.text].filter(Boolean).join('\n')}
                </Typography.Text>
              )}
            </Flexbox>
          );
        })}
    </Flexbox>
  );
};
export default ConversationRender;
