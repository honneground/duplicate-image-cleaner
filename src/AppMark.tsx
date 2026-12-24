/** Clean rounded-square brand mark matching the app icon. */
export function AppMark({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 512 512" aria-hidden="true">
      <rect x="28" y="28" width="456" height="456" rx="112" fill="#6141A8" />
      <g transform="translate(256 258) scale(3.35)">
        <rect x="-46" y="-32" width="84" height="61" rx="11" fill="#FFC49E" transform="rotate(-15)" />
        <g transform="rotate(9)">
          <rect x="-34" y="-26" width="79" height="58" rx="10" fill="#FAF6FF" />
          <circle cx="24" cy="-11" r="8" fill="#FF9969" />
          <path d="M-26 23L-7 -9 9 11 19 1 36 23Z" fill="#544094" />
        </g>
      </g>
    </svg>
  );
}
