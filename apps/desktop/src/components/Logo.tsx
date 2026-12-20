import { useId } from "react";

export function LogoMark({ size = 26 }: { size?: number }) {
  const id = useId().replace(/:/g, "");
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" aria-label="Chaos X Code">
      <defs>
        <linearGradient id={`bg${id}`} x1="6" y1="4" x2="58" y2="60" gradientUnits="userSpaceOnUse">
          <stop stopColor="#60A5FA" />
          <stop offset="0.55" stopColor="#3B82F6" />
          <stop offset="1" stopColor="#7C3AED" />
        </linearGradient>
        <linearGradient id={`fg${id}`} x1="20" y1="16" x2="46" y2="48" gradientUnits="userSpaceOnUse">
          <stop stopColor="#F0F9FF" />
          <stop offset="1" stopColor="#BFDBFE" />
        </linearGradient>
      </defs>
      <rect x="4" y="4" width="56" height="56" rx="17" fill={`url(#bg${id})`} />
      <rect x="4.75" y="4.75" width="54.5" height="54.5" rx="16.25" stroke="rgba(255,255,255,0.28)" strokeWidth="1.5" />
      <path
        d="M43.5 22.5c-3.2-3.4-8-4.3-12.3-1.9-5.4 3-7.6 10.4-4.9 16.2 2.6 5.6 9.4 7.9 14.8 5 2.6-1.4 4.4-3.6 5.4-6.2"
        stroke={`url(#fg${id})`}
        strokeWidth="5"
        strokeLinecap="round"
        fill="none"
      />
      <path d="M24 39.5c2.2 3.3 5.6 5.2 9.6 5.3" stroke="rgba(255,255,255,0.5)" strokeWidth="3" strokeLinecap="round" />
      <circle cx="45" cy="42.5" r="3.4" fill="#F0F9FF" />
      <circle cx="20.5" cy="21.5" r="2.2" fill="rgba(240,249,255,0.85)" />
      <path d="M30 30l7 7m0-7l-7 7" stroke="rgba(255,255,255,0.55)" strokeWidth="2.4" strokeLinecap="round" />
    </svg>
  );
}

export function LogoWordmark({ compact = false }: { compact?: boolean }) {
  return (
    <div className="flex items-center gap-2.5 min-w-0">
      <LogoMark size={compact ? 24 : 26} />
      {!compact && (
        <div className="flex items-baseline gap-2 min-w-0">
          <span className="text-[14.5px] font-semibold tracking-[-0.01em] text-white whitespace-nowrap">
            Chaos <span className="text-[var(--accent-bright)]">X</span> Code
          </span>
        </div>
      )}
    </div>
  );
}
