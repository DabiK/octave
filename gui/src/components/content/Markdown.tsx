import type { ComponentChildren } from "preact";
import { useMemo } from "preact/hooks";
import { parseMarkdown } from "../../lib/markdown.ts";
import type { Block, Inline } from "../../lib/markdown.ts";
import { Highlighted } from "./Code.tsx";

function inline(nodes: Inline[]): ComponentChildren {
  return nodes.map((node, index) => {
    switch (node.type) {
      case "text": return node.text;
      case "break": return <br key={index} />;
      case "code": return <code key={index}>{node.text}</code>;
      case "strong": return <strong key={index}>{inline(node.children)}</strong>;
      case "em": return <em key={index}>{inline(node.children)}</em>;
      case "del": return <del key={index}>{inline(node.children)}</del>;
      case "link": return <a key={index} href={node.href} target="_blank" rel="noopener noreferrer">{inline(node.children)}</a>;
    }
  });
}

function block(node: Block, index: number): ComponentChildren {
  switch (node.type) {
    case "heading": {
      const Tag = `h${Math.min(node.level + 2, 6)}` as "h3";
      return <Tag key={index} class={`md-h${node.level}`}>{inline(node.children)}</Tag>;
    }
    case "paragraph": return <p key={index}>{inline(node.children)}</p>;
    case "code": return <pre key={index} class="md-code">{node.lang && <span class="md-lang">{node.lang}</span>}<code><Highlighted lang={node.lang} text={node.text} /></code></pre>;
    case "rule": return <hr key={index} />;
    case "quote": return <blockquote key={index}>{node.children.map(block)}</blockquote>;
    case "list": {
      const items = node.items.map((item, at) => <li key={at}>{item.map(block)}</li>);
      return node.ordered ? <ol key={index} start={node.start}>{items}</ol> : <ul key={index}>{items}</ul>;
    }
    case "table": return (
      <div key={index} class="md-table">
        <table>
          <thead><tr>{node.head.map((cell, column) => <th key={column} style={node.align[column] ? { textAlign: node.align[column] } : undefined}>{inline(cell)}</th>)}</tr></thead>
          <tbody>{node.rows.map((row, at) => <tr key={at}>{row.map((cell, column) => <td key={column} style={node.align[column] ? { textAlign: node.align[column] } : undefined}>{inline(cell)}</td>)}</tr>)}</tbody>
        </table>
      </div>
    );
  }
}

/**
 * Réponse du modèle mise en forme. Le texte reste du texte : aucun HTML n'est interprété.
 * `label` en fait un article ainsi nommé : dans le fil, un lecteur d'écran distingue la réponse du message qui la précède.
 */
export function Markdown({ text, class: extra, label }: { text: string; class?: string; label?: string }) {
  const tree = useMemo(() => parseMarkdown(text), [text]);
  return <div class={`message md ${extra ?? ""}`} role={label ? "article" : undefined} aria-label={label}>{tree.map(block)}</div>;
}
