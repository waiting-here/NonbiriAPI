import type { Gesture } from './types';

export function GestureArt({ gesture }: { readonly gesture: Gesture }) {
  return (
    <svg
      className={`rps-gesture-art rps-gesture-art--${gesture}`}
      viewBox="0 0 96 96"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="48" cy="48" r="44" fill="currentColor" opacity=".09" />
      <circle
        cx="48"
        cy="48"
        r="41"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeDasharray="8 5"
        opacity=".28"
      />
      <path
        d="M48 4v5M48 87v5M4 48h5M87 48h5"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        opacity=".35"
      />
      {gesture === 'rock' ? (
        <>
          <path
            d="M23 53V37q0-10 10-10 7 0 9 5 4-9 12-5 5 1 6 7 9-4 13 4 9 0 10 9v13q-1 13-13 19H36Q22 70 23 53Z"
            fill="currentColor"
          />
          <path
            d="M34 35v15m10-15v13m11-13v14m10-9v12M26 54q3-7 10-4l15 7q4 6-3 9l-9-4"
            fill="none"
            stroke="var(--rps-gesture-cut, var(--nb-color-surface-raised))"
            strokeWidth="3"
            strokeLinecap="round"
          />
          <path d="M35 76h33v6H35Z" fill="currentColor" opacity=".58" />
          <path
            d="M19 31q8-12 22-14"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            opacity=".45"
          />
        </>
      ) : null}
      {gesture === 'scissors' ? (
        <>
          <path
            d="M28 65q-7-14 3-18l7 4-7-29q-2-10 7-11 6-1 8 8l5 25 8-28q3-9 10-5 5 3 2 12l-6 25q10-1 11 9 7 11-4 23H38Z"
            fill="currentColor"
          />
          <path
            d="m36 53 13 10q5 7-3 9l-10-6m16-18q-6 11 2 14l7 1m3-12q-5 9 3 13"
            fill="none"
            stroke="var(--rps-gesture-cut, var(--nb-color-surface-raised))"
            strokeWidth="3"
            strokeLinecap="round"
          />
          <path
            d="m24 19 8 10m42-8-9 10"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            opacity=".45"
          />
        </>
      ) : null}
      {gesture === 'paper' ? (
        <>
          <path
            d="M25 70V38c0-7 9-7 9 0V23c0-7 10-7 10 0v13-18c0-7 10-7 10 0v18-14c0-7 10-7 10 0v18-9c0-7 10-7 10 0v27c0 17-11 25-26 25-10 0-18-5-23-13Z"
            fill="currentColor"
          />
          <path
            d="M34 38v14m10-16v15m10-15v15m10-12v13M38 63q11-6 22 2"
            fill="none"
            stroke="var(--rps-gesture-cut, var(--nb-color-surface-raised))"
            strokeWidth="2.6"
            strokeLinecap="round"
          />
          <path
            d="m49 51 2.2 4.6 4.8.7-3.5 3.4.8 4.8-4.3-2.3-4.3 2.3.8-4.8-3.5-3.4 4.8-.7Z"
            fill="var(--rps-gesture-cut, var(--nb-color-surface-raised))"
            opacity=".72"
          />
        </>
      ) : null}
    </svg>
  );
}
