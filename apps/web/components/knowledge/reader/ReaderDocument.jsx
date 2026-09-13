import { Fragment } from "react";

// Conservative source rendering: React escapes all text. Raw HTML and embedded
// scripts are never executed. Rich tables/inline Markdown remain visible text.
export default function ReaderDocument({ text }) {
  return text.split(/\n\s*\n/).map((block, index) => {
    if (/^#{1,6}\s/.test(block) && !block.includes("\n"))
      return <h3 key={index}>{block.replace(/^#{1,6}\s+/, "")}</h3>;
    if (/^```/.test(block))
      return (
        <pre key={index}>
          <code>
            {block.replace(/^```[^\n]*\n?/, "").replace(/\n?```$/, "")}
          </code>
        </pre>
      );
    if (block.split("\n").every((line) => /^\s*[-*]\s/.test(line)))
      return (
        <ul key={index}>
          {block.split("\n").map((line, i) => (
            <li key={i}>{line.replace(/^\s*[-*]\s+/, "")}</li>
          ))}
        </ul>
      );
    return (
      <p key={index}>
        {block.split("\n").map((line, i) => (
          <Fragment key={i}>
            {i > 0 && <br />}
            {line}
          </Fragment>
        ))}
      </p>
    );
  });
}
