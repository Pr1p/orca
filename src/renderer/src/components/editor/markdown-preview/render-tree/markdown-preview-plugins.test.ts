import { expect, it } from 'vitest'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { MARKDOWN_REMARK_PLUGINS } from './markdown-preview-plugins'

type MarkdownNode = { type: string; children?: MarkdownNode[]; value?: string }

function isMarkdownNode(value: unknown): value is MarkdownNode {
  return (
    typeof value === 'object' && value !== null && 'type' in value && typeof value.type === 'string'
  )
}

function bodyNodes(markdown: string): MarkdownNode[] {
  const tree = unified().use(remarkParse).use(MARKDOWN_REMARK_PLUGINS).parse(markdown)
  return isMarkdownNode(tree) && Array.isArray(tree.children) ? tree.children : []
}

function headingTexts(nodes: MarkdownNode[]): string[] {
  return nodes
    .filter((node) => node.type === 'heading')
    .map((node) => (node.children ?? []).map((child) => child.value ?? '').join(''))
}

it('keeps a TOML front matter block out of the rendered body', () => {
  const nodes = bodyNodes(
    '+++\n# Site settings\ntitle = "Hello"\n+++\n\n# Real heading\n\nBody text.\n'
  )
  expect(nodes[0]?.type).toBe('toml')
  expect(headingTexts(nodes)).toEqual(['Real heading'])
})

it('still parses YAML front matter as front matter', () => {
  const nodes = bodyNodes('---\n# Site settings\ntitle: Hello\n---\n\n# Real heading\n')
  expect(nodes[0]?.type).toBe('yaml')
  expect(headingTexts(nodes)).toEqual(['Real heading'])
})
