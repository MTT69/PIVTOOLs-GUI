"use client";

import React, { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { errorMessage } from "@/lib/api";
import type { DatasetPaths } from "@/lib/jobPaths";
import { type PreviewSource, type PreviewStyle, datasetName, fetchPreview } from "@/lib/pivPreview";
import { type TestRun, spanPairs } from "@/lib/testRun";

/** Wait this long after the last change before drawing, so that a typed limit draws once. */
const DRAW_DELAY_MS = 200;

interface TestResultViewerProps {
  test: TestRun;
  launchedPaths: DatasetPaths[];
  cameras: number[];
  style: PreviewStyle;
}

interface Picture {
  src: string | null;
  error: string | null;
}

/** The vectors of an ended test run, one pair at a time, by the pair's number in the full run. */
export const TestResultViewer: React.FC<TestResultViewerProps> = ({ test, launchedPaths, cameras, style }) => {
  const [source, setSource] = useState<PreviewSource>(
    { dataset: launchedPaths[0].index, camera: cameras[0], pair: test.pairs.from });
  const [picture, setPicture] = useState<Picture | null>(null);
  const { varType, cmap, lowerLimit, upperLimit } = style;

  useEffect(() => {
    let current = true;
    const draw = async () => {
      let drawn: Picture;
      try {
        const src = await fetchPreview(source, { varType, cmap, lowerLimit, upperLimit }, test.end);
        drawn = {
          src,
          error: src === null
            ? `There are no vectors for pair ${source.pair}: the test did not reach it, or the number of pairs has changed since.`
            : null,
        };
      } catch (e) {
        drawn = { src: null, error: errorMessage(e) };
      }
      if (current) setPicture(drawn);
    };
    const timer = setTimeout(() => { void draw(); }, DRAW_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [source, varType, cmap, lowerLimit, upperLimit, test.end]);

  /** Show other vectors; the picture of the last ones goes at once, so it never stands under a new name. */
  const show = (change: Partial<PreviewSource>) => {
    setPicture(null);
    setSource(prev => ({ ...prev, ...change }));
  };
  const picker = (label: string, value: number, options: { value: number; text: string }[], onPick: (v: number) => void) => (
    <Select value={String(value)} onValueChange={(v) => onPick(Number(v))}>
      <SelectTrigger className="w-auto min-w-[8rem]" aria-label={label}><SelectValue /></SelectTrigger>
      <SelectContent>
        {options.map(o => <SelectItem key={o.value} value={String(o.value)}>{o.text}</SelectItem>)}
      </SelectContent>
    </Select>
  );

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="icon" aria-label="Previous pair" disabled={source.pair <= test.pairs.from}
          onClick={() => show({ pair: source.pair - 1 })}>
          <ChevronLeft className="h-4 w-4" />
        </Button>
        {picker("Pair", source.pair, spanPairs(test.pairs).map(p => ({ value: p, text: `Pair ${p}` })), pair => show({ pair }))}
        <Button variant="outline" size="icon" aria-label="Next pair" disabled={source.pair >= test.pairs.to}
          onClick={() => show({ pair: source.pair + 1 })}>
          <ChevronRight className="h-4 w-4" />
        </Button>
        {cameras.length > 1
          && picker("Camera", source.camera, cameras.map(c => ({ value: c, text: `Camera ${c}` })), camera => show({ camera }))}
        {launchedPaths.length > 1
          && picker("Dataset", source.dataset, launchedPaths.map(d => ({ value: d.index, text: datasetName(d.index, launchedPaths) })),
            dataset => show({ dataset }))}
      </div>
      <div className="min-h-[200px] flex items-center justify-center">
        {picture === null && <p className="text-gray-500">Drawing pair {source.pair}...</p>}
        {picture?.error && <p className="text-red-600 font-semibold whitespace-pre-wrap">{picture.error}</p>}
        {picture?.src && (
          <img src={`data:image/png;base64,${picture.src}`} alt={`Vectors of pair ${source.pair}`} className="rounded max-w-full" />
        )}
      </div>
    </div>
  );
};
