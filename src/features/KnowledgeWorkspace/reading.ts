// Restrict custom rendering to Markdown syntax nodes. Pasted HTML remains disabled.
type Node = {
  children?: Node[];
  data?: { hName?: string; hProperties?: Record<string, unknown> };
  depth?: number;
  type: string;
  url?: string;
  value?: string;
};
const plain = (node: Node): string => node.value ?? node.children?.map(plain).join('') ?? '';

export function notebookBlocks() {
  return (root: Node) => {
    const headings: Node[] = [];
    for (const node of root.children ?? []) {
      if (node.type === 'heading') {
        const id = 'kb-heading-' + headings.length;
        node.data = { ...node.data, hProperties: { id } };
        headings.push({
          children: [
            { children: [{ type: 'text', value: plain(node) }], type: 'link', url: '#' + id },
          ],
          data: { hProperties: { className: 'kb-depth-' + node.depth } },
          type: 'paragraph',
        });
      }
      if (node.type !== 'blockquote') continue;
      const first = node.children?.[0]?.children?.[0];
      if (first?.type !== 'text' || !first.value?.startsWith('[!TOGGLE]')) continue;
      const [title, ...rest] = first.value.slice('[!TOGGLE]'.length).split('\n');
      first.value = rest.join('\n');
      node.data = { hName: 'details' };
      node.children?.unshift({
        children: [{ type: 'text', value: title.trim() || '…' }],
        data: { hName: 'summary' },
        type: 'paragraph',
      });
    }
    for (const node of root.children ?? []) {
      if (
        node.type === 'paragraph' &&
        node.children?.length === 1 &&
        node.children[0].type === 'text' &&
        node.children[0].value === '[TOC]'
      ) {
        node.data = { hName: 'nav' };
        node.children = headings;
      }
    }
  };
}
