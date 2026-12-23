import type { ReactNode } from "react";
import { parseMarkdown, type Inline } from "@/shared/text/markdown-lite.ts";

// AI answers as React elements only (ADR-099): never HTML, never executed.

function inline(nodes: Inline[]): ReactNode[] {
  return nodes.map((node, index) => {
    switch (node.type) {
      case "text":
        return node.text;
      case "strong":
        return <strong key={index}>{inline(node.children)}</strong>;
      case "em":
        return <em key={index}>{inline(node.children)}</em>;
      case "code":
        return (
          <code key={index} className="rounded bg-sunken px-1 font-mono text-[0.9em]">
            {node.text}
          </code>
        );
      case "link":
        return (
          <a
            key={index}
            href={node.href}
            target="_blank"
            rel="noopener noreferrer nofollow"
            className="text-accent-strong underline"
          >
            {inline(node.children)}
          </a>
        );
    }
  });
}

export function SafeMarkdown({ text }: { text: string }) {
  const blocks = parseMarkdown(text);
  return (
    <div className="flex flex-col gap-2 break-words">
      {blocks.map((block, index) => {
        switch (block.type) {
          case "heading": {
            const Tag = block.level === 1 ? "h3" : block.level === 2 ? "h4" : "h5";
            return (
              <Tag key={index} className="font-semibold">
                {inline(block.children)}
              </Tag>
            );
          }
          case "paragraph":
            return <p key={index}>{inline(block.children)}</p>;
          case "quote":
            return (
              <blockquote key={index} className="border-l-2 border-rule pl-3 text-ink-muted">
                {inline(block.children)}
              </blockquote>
            );
          case "list": {
            const List = block.ordered ? "ol" : "ul";
            return (
              <List key={index} className={block.ordered ? "list-decimal pl-5" : "list-disc pl-5"}>
                {block.items.map((item, i) => (
                  <li key={i}>{inline(item)}</li>
                ))}
              </List>
            );
          }
          case "code":
            return (
              <pre
                key={index}
                className="overflow-x-auto rounded bg-sunken p-2 font-mono text-xs whitespace-pre-wrap"
              >
                {block.text}
              </pre>
            );
          case "rule":
            return <hr key={index} className="border-rule" />;
        }
      })}
    </div>
  );
}
