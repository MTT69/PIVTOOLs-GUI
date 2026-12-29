/** The images a moved-board fit left out and why, one line each; nothing when it used them all. */
export function LeftOutImages({ lines }: { lines: string[] }) {
  if (lines.length === 0) return null;
  return (
    <div className="text-sm text-amber-700">
      <p>Images left out of the fit:</p>
      {lines.map((line) => <p key={line}>{line}</p>)}
    </div>
  );
}
