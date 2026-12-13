import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

import { CodeBlock } from "../kit/affect/CodeBlock";
import { isStreamWord, StreamWord, useStreamWords } from "../kit/transitions/StreamingText";

/** The parts of a syntax-tree node read below. */
type TreeNode = { type: string; value?: string; tagName?: string; properties?: Record<string, unknown>; children?: TreeNode[] };

const textOf = (node: TreeNode): string => (node.type === "text" ? (node.value ?? "") : (node.children ?? []).map(textOf).join(""));

const components: Components = {
  // A fenced block: its language named, one press to copy it.
  pre({ node, children }) {
    const code = (node as TreeNode | undefined)?.children?.find((child) => child.tagName === "code");
    if (!code) return <pre>{children}</pre>;
    const classes = code.properties?.className;
    const language = (Array.isArray(classes) ? classes : []).map(String).find((name) => name.startsWith("language-"));
    return <CodeBlock code={textOf(code)} language={language?.slice("language-".length)} />;
  },
  // A word that is still arriving. Older words turn back into plain text, which moves the spans along their line,
  // so each is keyed by its own moment: a span never passes from one word to the next.
  span({ node: _node, className, children, ...rest }) {
    const born = (rest as Record<string, unknown>)["data-born"];
    if (isStreamWord(className) && typeof born === "string") {
      return (
        <StreamWord key={born} born={Number(born)}>
          {children}
        </StreamWord>
      );
    }
    return (
      <span className={className} {...rest}>
        {children}
      </span>
    );
  },
};

/** Serif prose from markdown. While `streaming`, each new word resolves in instead of popping. */
export function Markdown({ children, streaming = false }: { children: string; streaming?: boolean }) {
  const rehypePlugins = useStreamWords(streaming);
  return (
    <div className="prose">
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={rehypePlugins} components={components}>
        {children}
      </ReactMarkdown>
    </div>
  );
}
