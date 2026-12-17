import { theme } from 'antd';
import { diffLines } from 'diff';

export const InstructionDiff = ({ before, after }: { after: string; before?: string }) => {
  const { token } = theme.useToken();
  const changes =
    before && before !== after
      ? diffLines(before + '\n', after + '\n', { maxEditLength: 500 })
      : undefined;
  return (
    <pre
      style={{
        margin: 0,
        maxHeight: 320,
        overflow: 'auto',
        overflowWrap: 'anywhere',
        whiteSpace: 'pre-wrap',
      }}
    >
      {changes ? (
        changes.map(({ added, removed, value }, index) => (
          <span
            key={index}
            style={{
              background: added ? token.colorSuccessBg : removed ? token.colorErrorBg : undefined,
            }}
          >
            {value.replaceAll(/^(.+)$/gm, (line) => (added ? '+ ' : removed ? '- ' : '  ') + line)}
          </span>
        ))
      ) : before && before !== after ? (
        <>
          <del>{before}</del>
          {'\n'}
          <ins>{after}</ins>
        </>
      ) : (
        after
      )}
    </pre>
  );
};
