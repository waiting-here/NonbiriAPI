export function HomeCoast() {
  return (
    <svg
      viewBox="0 0 720 164"
      preserveAspectRatio="xMaxYMax meet"
      className="home-coast"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="506" cy="71" r="43" fill="var(--coast-sun)" />
      <path
        d="M170 75h170m-58-8h62m174-2h133m-96-6h44M110 93h90"
        fill="none"
        stroke="var(--coast-glint)"
        strokeWidth="3"
        strokeLinecap="round"
      />
      <path
        fill="var(--coast-distant)"
        d="M0 111q86 1 140-6c34-4 47-16 73-14s44 14 94 18l90 4 98-3c77-2 77-30 109-22 57 15 78-39 116-35v87H0Z"
      />
      <path fill="var(--coast-water)" d="M0 113q126-4 290-1t430-3v55H0Z" />
      <g strokeLinecap="round" fill="none">
        <path
          stroke="var(--coast-glint)"
          strokeWidth="2.5"
          d="M457 116h87m-70 4h66m-91 5h44m12 0h47m-75 6h52m-29 5h41m-77 7h49m-11 7h19M134 128h102m-41 5h66m-68 14h-45m425-24h53"
        />
        <path
          stroke="var(--coast-deep)"
          strokeWidth="2"
          strokeLinejoin="round"
          d="M401 44q6-3 13 3 3-9 10-10m12 21q4-3 9 0 2-6 7-7m110-20q6 0 9 5 4-7 11-6"
        />
      </g>
      <g fill="var(--coast-deep)">
        <path d="M720 81q-48-5-79 8c-28 12-48 7-75 22 65 0 100 7 154 3Z" />
        <path d="M633 94l4-31h12l4 30Z" fill="var(--coast-glint)" />
        <path d="M636 72h14l1 7h-16Z" fill="var(--coast-roof)" />
        <path d="M633 64h20v-3h-3v-9h-14v9h-3Zm0-12 10-8 10 8Zm9-9h2v4h-2Z" />
        <path d="M639 54h8v7h-8Z" fill="var(--coast-sun)" />
        <path d="M663 89V74h20v16Z" fill="var(--coast-glint)" />
        <path d="M660 75l9-8h9l8 8Z" fill="var(--coast-roof)" />
        <path d="M667 79h5v11h-5Zm9 0h4v4h-4Z" />
      </g>
      <g transform="translate(287 65) rotate(-9 70 43)">
        <path
          fill="var(--coast-whale, var(--coast-deep))"
          d="M0 48C20 4 99-16 114 24c8 24-51 42-92 28C14 68-9 68-20 54q8-6 20-6-13-4-14-23Q8 29 0 48Z"
        />
        <path fill="var(--coast-glint)" d="M40 54c33-1 57-12 75-26 0 21-46 34-75 26" />
        <path fill="var(--coast-whale, var(--coast-deep))" d="M73 41q-6 24-38 21 13-8 18-20Z" />
        <circle cx="89" cy="28" r="2.5" fill="var(--coast-eye, var(--coast-glint))" />
      </g>
      <path
        d="M356 69q-2-10-9-12m16 11q1-10 10-15m-14 5q-3-8-2-12"
        stroke="var(--coast-deep)"
        strokeWidth="3"
        strokeLinecap="round"
        fill="none"
      />
      <path
        fill="var(--coast-near)"
        d="M0 143q88 12 181-1 97-12 158 2c120 26 256-34 381-19v39H0Z"
      />
      <path
        fill="var(--coast-deep)"
        opacity=".47"
        d="M141 164q108-22 236-6c81 11 204-39 343-16v22Z"
      />
    </svg>
  );
}
