import { linkSegments } from "@/lib/configRefusal";

/**
 * A refused config's lines, one paragraph each, in the order given, with every
 * web address as a link (the manual's "how to fix" page opens in a new tab).
 */
export function RefusalLines({ lines, className }: { lines: readonly string[]; className?: string }) {
  return (
    <div className={className}>
      {lines.map((line, i) => (
        <p key={i} className="whitespace-pre-wrap break-words">
          {linkSegments(line).map((segment, j) =>
            segment.href ? (
              <a
                key={j}
                href={segment.href}
                target="_blank"
                rel="noopener noreferrer"
                className="underline font-medium"
              >
                {segment.text}
              </a>
            ) : (
              <span key={j}>{segment.text}</span>
            ),
          )}
        </p>
      ))}
    </div>
  );
}
