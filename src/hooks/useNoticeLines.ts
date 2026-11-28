import { useRef, useState } from 'react';
import { NoticeLines } from '@/lib/noticeLines';

/** The lines of one set of source boxes, held in React state so a change re-renders them. */
export function useNoticeLines<N>(): { notices: ReadonlyMap<number, N>; lines: NoticeLines<N> } {
  const [notices, setNotices] = useState<ReadonlyMap<number, N>>(new Map());
  const linesRef = useRef<NoticeLines<N> | null>(null);
  if (linesRef.current === null) linesRef.current = new NoticeLines<N>(setNotices);
  return { notices, lines: linesRef.current };
}
