const lines = {
  undo: 'M4 9h10a6 6 0 010 12h-4M9 4L4 9l5 5',
  redo: 'M20 9H10a6 6 0 000 12h4m1-17l5 5-5 5',
  grid: 'M8 3v18m8-18v18M3 8h18M3 16h18',
  digits: 'M10 5H4v14h6M14 5h6v14h-6M10 10l2-2v8',
  fit: 'M3 9V4h5m13 5V4h-5m5 11v5h-5M3 15v5h5M9 9h6v6H9Z',
  open: 'M3 9V4h5m13 5V4h-5m5 11v5h-5M3 15v5h5',
  close: 'M3 9h6V3m12 6h-6V3m0 18v-6h6M9 21v-6H3',
  examples: 'M3 4h7v7H3zm11 0h7v7h-7zM3 15h7v6H3zm11 0h7v6h-7z',
  duplicate: 'M9 8h11v12H9zM5 16H4V4h11v1M12 14h5m-2.5-2.5v5',
  up: 'M5 12l7-7 7 7M12 5v15',
  trial: 'M6 4l13 8-13 8Z',
  publish: 'M12 3v13m-5-8 5-5 5 5M4 15v6h16v-6',
  verify: 'M5 4h14v9c0 4-4 6-7 8-3-2-7-4-7-8ZM9 12l2 2 4-5',
  save: 'M5 3h11l4 4v14H4V3zM8 3v6h7V3M8 21v-7h8v7',
  layers: 'm3 7 9-4 9 4-9 4ZM3 12l9 4 9-4M3 17l9 4 9-4',
} as const;
export function EditorIcon({ name }: { name: keyof typeof lines }) {
  return (
    <svg
      aria-hidden="true"
      className="ff-editor-icon"
      width="19"
      height="19"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={lines[name]} />
    </svg>
  );
}
