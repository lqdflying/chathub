import { Theme, css } from 'antd-style';
import { rgba } from 'polished';

export default ({ token }: { prefixCls: string; token: Theme }) => css`
  .${token.prefixCls}-popover {
    z-index: 1100;
  }

  .${token.prefixCls}-menu-sub.${token.prefixCls}-menu-vertical {
    border: 1px solid ${token.colorBorder};
    box-shadow: ${token.boxShadow};
  }

  .${token.prefixCls}-menu-item-selected {
    .${token.prefixCls}-menu-title-content {
      color: ${token.colorText};
    }
  }

  .${token.prefixCls}-modal-mask, .${token.prefixCls}-drawer-mask {
    background: ${rgba(token.colorBgLayout, 0.5)} !important;
    backdrop-filter: blur(2px);
  }

  /*
   * antd image-preview lightbox (used by the mermaid click-to-zoom). @lobehub/ui
   * hardcodes the preview mask to an opaque container color and opens at the
   * image's intrinsic size, so the backdrop looks like a flat panel and small
   * diagrams show tiny. Restore a translucent scrim and let the (vector) image
   * scale toward the viewport. Global to all antd previews — the scrim is
   * desirable everywhere; the size cap only enlarges, never distorts.
   */
  .${token.prefixCls}-image-preview-mask {
    background: ${rgba(token.colorBgLayout, 0.5)} !important;
  }

  .${token.prefixCls}-image-preview-img {
    max-width: 90vw;
    max-height: 90vh;
  }

  /*
   * The scrim above follows the theme, but antd and @lobehub/ui draw the
   * lightbox close button, arrows and toolbar in white. A dark backing keeps
   * them visible on the light-theme scrim.
   */
  .${token.prefixCls}-image-preview-close,
    .${token.prefixCls}-image-preview-switch-left,
    .${token.prefixCls}-image-preview-switch-right,
    .${token.prefixCls}-image-preview-footer
    > :not(.${token.prefixCls}-image-preview-progress) {
    background: ${rgba('#000', 0.6)} !important;
  }

  .${token.prefixCls}-image-preview-progress {
    color: ${token.colorText};
  }

  /* viewport-fit=cover puts the page under the phone status bar, so the close button moves below it */
  .${token.prefixCls}-image-preview-operations-wrapper .${token.prefixCls}-image-preview-close {
    inset-block-start: max(${token.marginXL}px, env(safe-area-inset-top) + ${token.marginXS}px);
  }

  /*
   * Settings switches: only the control toggles — not the full row label.
   * Ant Design associates horizontal Form.Item labels with the switch input.
   * Keep native Form.Item tooltips (.ant-form-item-tooltip) interactive and
   * inline next to the title so help icons do not float mid-row.
   * Label activation on help-icon click/mousedown is cancelled in
   * FormItemTooltipGuard (capture-phase preventDefault).
   */
  .${token.prefixCls}-form-item:has(.${token.prefixCls}-switch)
    .${token.prefixCls}-form-item-label
    > label {
    display: inline-flex;
    gap: 6px;
    align-items: center;

    cursor: default;
    pointer-events: none;
  }

  .${token.prefixCls}-form-item:has(.${token.prefixCls}-switch)
    .${token.prefixCls}-form-item-label
    .${token.prefixCls}-form-item-tooltip,
  .${token.prefixCls}-form-item:has(.${token.prefixCls}-switch)
    .${token.prefixCls}-form-item-label
    .chathub-form-label-tooltip {
    cursor: help;
    pointer-events: auto;
  }
`;
