import { createStyles } from 'antd-style';

export const useStyles = createStyles(({ css, token }) => ({
  card: css`
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 12px;
    border: 1px solid ${token.colorBorderSecondary};
    border-radius: 10px;
    margin-block: 10px;
    min-width: 0;
    overflow-wrap: anywhere;
    > span {
      flex: 1;
    }
  `,
  format: css`
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    align-items: center;
    margin-top: 14px;
    padding-block: 6px;
    border-block: 1px solid ${token.colorBorderSecondary};
    color: ${token.colorTextSecondary};
  `,
  main: css`
    flex: 1;
    min-width: 0;
    overflow: auto;
    overscroll-behavior: contain;
    position: relative;
  `,
  nav: css`
    padding: 16px 10px;
    display: flex;
    flex-direction: column;
    gap: 10px;
    .ant-tree {
      background: transparent;
    }
    .ant-tree-treenode {
      width: 100%;
      padding-block: 2px;
    }
    .ant-tree-node-content-wrapper {
      min-width: 0;
      flex: 1;
    }
    .ant-btn {
      justify-content: flex-start;
    }
  `,
  paper: css`
    margin: auto;
    max-width: 900px;
    padding: clamp(20px, 5vw, 72px) clamp(16px, 4vw, 48px) 96px;
    .cm-editor {
      font-size: 16px;
      color: ${token.colorText};
    }
    .cm-editor.cm-focused {
      outline: none;
    }
    .cm-content {
      padding: 12px 0 80px;
      caret-color: ${token.colorText};
    }
    .cm-scroller {
      font-family: inherit;
      line-height: 1.85;
      overflow: visible;
      min-height: 42vh;
    }
    .cm-line {
      padding: 0;
      overflow-wrap: anywhere;
    }
    .cm-tooltip {
      background: ${token.colorBgElevated};
      border: 1px solid ${token.colorBorder};
    }
    .cm-tooltip-autocomplete ul {
      font-family: inherit;
    }
    .cm-cursor {
      border-left-color: ${token.colorText};
    }
    .kb-ATXHeading1,
    .kb-ATXHeading2,
    .kb-ATXHeading3,
    .kb-ATXHeading4,
    .kb-ATXHeading5,
    .kb-ATXHeading6,
    .kb-StrongEmphasis {
      font-weight: 650;
    }
    .kb-ATXHeading1 {
      font-size: 1.75em;
    }
    .kb-ATXHeading2 {
      font-size: 1.4em;
    }
    .kb-ATXHeading3 {
      font-size: 1.2em;
    }
    .kb-Emphasis {
      font-style: italic;
    }
    .kb-Strikethrough {
      text-decoration: line-through;
    }
    .kb-InlineCode {
      background: ${token.colorFillSecondary};
      font-family: monospace;
    }
    .cm-gutters {
      background: transparent;
      color: ${token.colorTextTertiary};
      border: none;
    }
    .cm-foldGutter {
      cursor: pointer;
    }
    .cm-foldPlaceholder {
      background: ${token.colorFillSecondary};
      color: ${token.colorTextSecondary};
    }
    .kb-underline {
      text-decoration: underline;
    }
    .kb-highlight,
    mark {
      background: ${token.gold3};
      color: ${token.colorText};
      border-radius: 3px;
    }
    .kb-callout,
    .kb-Blockquote {
      padding-inline: 12px;
      border-inline-start: 3px solid ${token.colorBorder};
      color: ${token.colorTextSecondary};
    }
    .kb-callout {
      background: ${token.colorInfoBg};
      border-color: ${token.colorInfoBorder};
    }
    .kb-FencedCode,
    .kb-Table {
      background: ${token.colorFillQuaternary};
      font-family: monospace;
      padding-inline: 8px;
    }
    .kb-HorizontalRule {
      color: ${token.colorTextTertiary};
      border-bottom: 1px solid ${token.colorBorder};
    }
    input[type='checkbox'] {
      cursor: pointer;
      accent-color: ${token.colorPrimary};
    }
    details {
      margin-block: 12px;
      padding: 8px 12px;
      border-radius: 8px;
      background: ${token.colorFillQuaternary};
    }
    summary {
      cursor: pointer;
      font-weight: 600;
    }
    nav p {
      margin-block: 4px;
    }
    .kb-depth-2 {
      padding-inline-start: 16px;
    }
    .kb-depth-3 {
      padding-inline-start: 32px;
    }
    .kb-file {
      padding: 5px 12px;
      border-radius: 8px;
      border: 1px solid ${token.colorBorder};
    }
    img {
      max-width: 100%;
      max-height: 60vh;
      border-radius: 8px;
    }
    a {
      color: ${token.colorLink};
    }
  `,
  root: css`
    display: flex;
    flex: 1;
    min-width: 0;
    min-height: 0;
    width: 100%;
    overflow: hidden;
    background: ${token.colorBgContainer};
  `,
  row: css`
    display: flex;
    gap: 8px;
    align-items: center;
    min-width: 0;
    > span {
      flex: 1;
      min-width: 0;
      text-overflow: ellipsis;
      white-space: nowrap;
      overflow: hidden;
    }
  `,
  sidebar: css`
    width: clamp(240px, 22vw, 340px);
    flex: none;
    border-inline-end: 1px solid ${token.colorBorderSecondary};
    background: ${token.colorFillQuaternary};
    overflow: auto;
  `,
  title: css`
    font-size: clamp(26px, 3vw, 38px);
    padding: 0;
    font-weight: 700;
    letter-spacing: -0.03em;
  `,
  toolbar: css`
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    padding: 12px 18px;
    position: sticky;
    top: 0;
    z-index: 4;
    background: ${token.colorBgContainer};
    border-bottom: 1px solid ${token.colorBorderSecondary};
    .ant-breadcrumb {
      flex: 1;
      min-width: 120px;
      overflow-wrap: anywhere;
    }
    @media (max-width: 768px) {
      padding: 8px;
    }
  `,
}));
