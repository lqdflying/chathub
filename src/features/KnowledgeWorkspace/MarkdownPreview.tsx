'use client';

import { Markdown } from '@lobehub/ui';
import { Link, type LinkProps } from '@lobehub/ui/mdx';
import { CodeXml, Download, FileBox, FileText } from 'lucide-react';
import { type ReactNode, createContext, memo, useContext } from 'react';
import { useTranslation } from 'react-i18next';

import {
  renderCodeBlockActions,
  renderCodeBlockBody,
} from '@/features/Conversation/components/CodeBlockActions';
import { isVisualCode } from '@/features/Conversation/components/CodeBlockActions/visualCode';
import MarkdownTable from '@/features/Conversation/components/MarkdownTable';
import { parseKnowledgeLink } from '@/helpers/knowledgeReference';
import { useUserStore } from '@/store/user';
import { userGeneralSettingsSelectors } from '@/store/user/selectors';
import { attachmentRoot } from '@/tools/knowledge/model';

import type { Detail } from './catalog';
import { notebookBlocks } from './reading';

type PageFile = Detail['files'][number] & { viewChunks?: () => void };
export const PageFiles = createContext<PageFile[]>([]);

export function Attachment({ id, label }: { id: string; label?: ReactNode }) {
  const { t } = useTranslation('file', { keyPrefix: 'workspace' });
  const file = useContext(PageFiles).find((item) => item.id === id);
  const href = attachmentRoot + encodeURIComponent(id);
  return (
    <span className="kb-file">
      <a href={href} rel="noopener noreferrer" target="_blank" title={t('preview')}>
        <FileText size={18} />
        <span>{label || file?.name || id}</span>
        {file && <small>{Math.ceil(file.size / 1024)} KB</small>}
      </a>
      {file?.viewChunks && (
        <button
          aria-label={t('viewChunks', { name: file.name })}
          onClick={file.viewChunks}
          onMouseDown={(event) => event.preventDefault()}
          title={t('viewChunks', { name: file.name })}
          type="button"
        >
          <FileBox size={16} />
        </button>
      )}
      <a aria-label={t('download')} download={file?.name || true} href={href} title={t('download')}>
        <Download size={16} />
      </a>
    </span>
  );
}

function PageLink(props: LinkProps) {
  const ref = parseKnowledgeLink(
    props.href ?? '',
    typeof window === 'undefined' ? undefined : window.location.origin,
  );
  if (ref?.kind === 'file') return <Attachment id={ref.id} label={props.children} />;
  return <Link {...props} node={undefined} />;
}

const components = { a: PageLink, table: MarkdownTable };
const plugins = [notebookBlocks];

const MarkdownPreview = memo(({ children }: { children: string }) => {
  const { highlighterTheme, mermaidTheme } = useUserStore(userGeneralSettingsSelectors.config);
  return (
    <Markdown
      allowHtml={false}
      className="kb-markdown"
      componentProps={{
        highlight: {
          actionsRender: renderCodeBlockActions,
          // A notebook can contain imported HTML. Show its source until the user requests a preview.
          bodyRender: (props) =>
            isVisualCode(props.content, props.language)
              ? props.originalNode
              : renderCodeBlockBody(props),

          icon: <CodeXml size={16} />,
          theme: highlighterTheme,
        },
        mermaid: { theme: mermaidTheme },
      }}
      components={components}
      enableGithubAlert
      enableImageGallery
      enableLatex
      enableStream={false}
      fontSize={16}
      fullFeaturedCodeBlock
      headerMultiple={0.5}
      lineHeight={1.7}
      remarkPlugins={plugins}
      variant="chat"
    >
      {children}
    </Markdown>
  );
});

export default MarkdownPreview;
