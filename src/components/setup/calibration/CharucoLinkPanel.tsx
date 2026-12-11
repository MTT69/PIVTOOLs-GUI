"use client";

import React, { useMemo } from "react";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import type { JointImage } from "@/lib/jointCalibration";

/** Shared corners two cameras need for the panel to count them as linked. */
const MIN_SHARED_CORNERS = 2;

/** One camera pair's ChArUco overlap: how many global corner ids both cameras see. */
interface CharucoLink {
  a: number;
  b: number;
  shared: number;
}

/** Whether every camera is joined into one component by pairs sharing enough corners (union-find). */
function camerasConnected(cams: number[], edges: CharucoLink[]): boolean {
  if (cams.length < 2) return true;
  const parent = new Map<number, number>(cams.map((c) => [c, c]));
  const find = (x: number): number => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    return r;
  };
  for (const e of edges) {
    if (e.shared < MIN_SHARED_CORNERS) continue;
    const ra = find(e.a);
    const rb = find(e.b);
    if (ra !== rb) parent.set(ra, rb);
  }
  const root = find(cams[0]);
  return cams.every((c) => find(c) === root);
}

/**
 * The ChArUco rig's automatic link: corner ids are the same in every camera, so the cameras are
 * tied into one world frame with no clicks. Per camera pair, how many global corners both see;
 * the overlap is reassurance, not a requirement (each camera also localises against the board).
 * Every rig camera counts: one with no labelled image is not linked, so the panel is not green.
 */
export const CharucoLinkPanel: React.FC<{ images: JointImage[]; cameras: number[] }> = ({ images, cameras }) => {
  const links = useMemo(() => {
    const perCam = new Map<number, Set<string>>();
    for (const im of images) {
      if (!im.globalIndex || im.globalIndex.length === 0) continue;
      let s = perCam.get(im.camera);
      if (!s) { s = new Set<string>(); perCam.set(im.camera, s); }
      for (const g of im.globalIndex) s.add(`${g[0]},${g[1]}`);
    }
    const cams = [...cameras].sort((a, b) => a - b);
    const out: CharucoLink[] = [];
    for (let i = 0; i < cams.length; i++) {
      for (let j = i + 1; j < cams.length; j++) {
        const A = perCam.get(cams[i]);
        const B = perCam.get(cams[j]);
        if (!A || !B) continue;
        let n = 0;
        for (const k of A) if (B.has(k)) n++;
        if (n > 0) out.push({ a: cams[i], b: cams[j], shared: n });
      }
    }
    return {
      links: out,
      connected: camerasConnected(cams, out),
      unlabelled: cams.filter((c) => !perCam.has(c)),
    };
  }, [images, cameras]);

  return (
    <Alert className={links.connected ? "border-green-300 bg-green-50" : "border-amber-300 bg-amber-50"}>
      <AlertTitle className="text-sm flex items-center gap-1">
        {links.connected
          ? <CheckCircle2 className="h-4 w-4 text-green-600" />
          : <AlertTriangle className="h-4 w-4 text-amber-600" />}
        Auto-linked by ChArUco corner id
      </AlertTitle>
      <AlertDescription className="text-xs space-y-1">
        <div className="flex flex-wrap gap-3">
          {links.links.length > 0 ? (
            links.links.map((l) => (
              <span key={`${l.a}-${l.b}`}>
                cam{l.a} &cap; cam{l.b}: <strong>{l.shared}</strong> shared corners
              </span>
            ))
          ) : (
            <span>cameras share no corners — each still localizes against the board independently</span>
          )}
        </div>
        {links.unlabelled.length > 0 && (
          <div className="text-amber-800">
            No labelled image on {links.unlabelled.map((c) => `cam${c}`).join(", ")}: not linked to the rig.
          </div>
        )}
        <div className="text-muted-foreground">
          Corner ids place every camera in one world frame automatically, with no clicks.
        </div>
      </AlertDescription>
    </Alert>
  );
};
