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
  command: css`
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 22px;
    kbd {
      font: 12px ${token.fontFamilyCode};
      color: ${token.colorTextTertiary};
    }
  `,
  format: css`
    --kb-accent: color-mix(in srgb, ${token.colorPrimaryText} 65%, ${token.colorText});
    position: sticky;
    top: var(--kb-header-height, 0px);
    z-index: 3;
    display: flex;
    align-items: center;
    gap: 2px;
    margin-block: 16px 4px;
    padding: 5px;
    border: 1px solid ${token.colorBorderSecondary};
    border-radius: 12px;
    color: ${token.colorTextSecondary};
    background: ${token.colorBgContainer};
    box-shadow: 0 2px 5px ${token.colorFillQuaternary};
    button {
      display: inline-flex;
      flex: none;
      align-items: center;
      justify-content: center;
      gap: 5px;
      width: 32px;
      height: 32px;
      padding: 0;
      border: 0;
      border-radius: 7px;
      font: 500 13px ${token.fontFamily};
      color: ${token.colorText};
      background: transparent;
      cursor: pointer;
      &:hover:not(:disabled),
      &[aria-expanded='true'] {
        background: ${token.colorFillTertiary};
      }
      &:focus-visible {
        outline: 2px solid ${token.colorPrimary};
        outline-offset: -2px;
      }
      &:disabled {
        cursor: default;
        color: ${token.colorTextDisabled};
      }
      &[aria-pressed='true'] {
        color: var(--kb-accent, ${token.colorPrimaryText});
        background: ${token.colorPrimaryBg};
      }
      svg {
        flex: none;
      }
    }
    .kb-style,
    .kb-insert {
      width: auto;
      padding-inline: 8px;
    }
    .kb-style {
      flex-shrink: 1;
      min-width: 46px;
      gap: 6px;
      &:has(span) {
        width: 146px;
      }
      span {
        flex: 1;
        text-align: start;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
    }
    .kb-insert {
      color: var(--kb-accent, ${token.colorPrimaryText});
      background: ${token.colorPrimaryBg};
      &:hover:not(:disabled) {
        background: ${token.colorPrimaryBgHover};
      }
    }
    .kb-space {
      flex: 1;
    }
    .kb-separator {
      flex: none;
      width: 1px;
      height: 18px;
      margin-inline: 4px;
      background: ${token.colorBorderSecondary};
    }
    @media (pointer: coarse) {
      button {
        height: 38px;
      }
    }
    @container (max-width: 530px) {
      button {
        width: 38px;
        height: 38px;
      }
    }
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
    container-type: inline-size;
    margin: auto;
    max-width: 900px;
    padding: clamp(20px, 4vw, 48px) clamp(16px, 4vw, 48px) 80px;
    .kb-markdown {
      min-width: 0;
      max-width: 100%;
      overflow-wrap: anywhere;
      .languageTitle {
        justify-content: flex-start;
        color: ${token.colorTextSecondary};
      }
      [data-code-type='highlighter'] {
        border-radius: 10px;
        box-shadow: inset 0 0 0 1px ${token.colorBorderSecondary};
      }
      .markdown-alert {
        padding-block: 12px;
        border-start-end-radius: 8px;
        border-end-end-radius: 8px;
        background: ${token.colorFillQuaternary};
      }
      table {
        max-width: 100%;
      }
    }
    > .kb-markdown {
      margin-top: 24px;
    }
    .cm-editor {
      font-size: 16px;
      color: ${token.colorText};
    }
    .cm-editor.cm-focused {
      outline: none;
    }
    .cm-content {
      min-width: 0;
      padding: 16px 0 40px;
      caret-color: ${token.colorText};
    }
    .cm-scroller {
      font-family: inherit;
      line-height: 1.7;
      overflow: visible;
      min-height: 42vh;
    }
    .kb-source .cm-scroller {
      font-family: ${token.fontFamilyCode};
      font-size: 14px;
    }
    .cm-line {
      padding: 0;
      overflow-wrap: anywhere;
    }
    .kb-live .cm-line:has(> br:only-child) {
      line-height: 0.95;
    }
    .kb-block {
      position: relative;
      display: flow-root;
      white-space: normal;
      max-width: 100%;
    }
    .kb-edit-block {
      position: absolute;
      inset-inline-start: -27px;
      inset-block-start: 1px;
      z-index: 1;
      display: grid;
      place-items: center;
      width: 26px;
      height: 26px;
      padding: 0;
      cursor: pointer;
      border: 0;
      border-radius: 6px;
      color: ${token.colorTextTertiary};
      background: ${token.colorBgContainer};
      &:hover,
      &:focus-visible {
        color: ${token.colorText};
        background: ${token.colorFillTertiary};
      }
    }
    @media (hover: hover) {
      .kb-block:not(:hover, :focus-within) .kb-edit-block,
      .cm-editor:not(:hover, :focus-within) .cm-foldGutter {
        opacity: 0;
      }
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
      font-size: 1.8em;
    }
    .kb-ATXHeading2 {
      font-size: 1.5em;
    }
    .kb-ATXHeading3 {
      font-size: 1.25em;
    }
    .kb-ATXHeading4 {
      font-size: 1.125em;
    }
    .kb-Emphasis {
      font-style: italic;
    }
    .kb-Strikethrough {
      text-decoration: line-through;
    }
    .kb-InlineCode {
      border: 1px solid ${token.colorBorderSecondary};
      border-radius: 5px;
      background: ${token.colorFillQuaternary};
      padding: 0.12em 0.35em;
      font-family: ${token.fontFamilyCode};
      font-size: 0.9em;
    }
    .cm-gutters {
      z-index: 0;
      pointer-events: none;
      background: transparent;
      color: ${token.colorTextTertiary};
      border: none;
    }
    .cm-foldGutter .cm-gutterElement > span {
      pointer-events: auto;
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
    .cm-line input[type='checkbox'] {
      width: 16px;
      height: 16px;
      margin: 0 3px 0 0;
      vertical-align: -2px;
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
    .kb-file-host {
      display: inline-block;
      vertical-align: middle;
      max-width: 100%;
    }
    .kb-file {
      display: inline-flex;
      max-width: 100%;
      vertical-align: middle;
      align-items: center;
      border-radius: 10px;
      border: 1px solid ${token.colorBorder};
      background: ${token.colorBgContainer};
      box-shadow: ${token.boxShadowTertiary};
      &.kb-file > a {
        display: inline-flex;
        align-items: center;
        gap: 9px;
        color: ${token.colorText};
        font-size: 14px;
        font-weight: 500;
        padding: 10px 12px;
        text-decoration: none;
        min-width: 0;
        &:hover {
          color: ${token.colorLink};
        }
      }
      svg {
        flex: none;
        color: ${token.colorTextSecondary};
      }
      a:first-child svg {
        color: ${token.colorPrimary};
      }
      span {
        overflow-wrap: anywhere;
        white-space: normal;
      }
      small {
        white-space: nowrap;
        color: ${token.colorTextTertiary};
      }
      > button {
        display: inline-flex;
        align-items: center;
        align-self: stretch;
        padding-inline: 12px;
        border: 0;
        background: transparent;
        cursor: pointer;
        &:hover svg, &:focus-visible svg {
          color: ${token.colorPrimary};
        }
      }
      > button, > a:last-child {
        flex: none;
        border-inline-start: 1px solid ${token.colorBorderSecondary};
      }
    }
    img {
      max-width: 100%;
      max-height: 60vh;
      object-fit: contain;
      border-radius: 10px;
    }
    .cm-line > a > img {
      vertical-align: middle;
      box-shadow: 0 0 0 1px ${token.colorBorderSecondary};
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
    height: 100%;
    min-height: 0;
    overflow: auto;
  `,
  title: css`
    font-size: clamp(28px, 3.5vw, 38px);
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
