interface ProduceArtworkProps {
  sku: string;
  name: string;
  accentBg: string;
  accentInk: string;
}

export function ProduceArtwork({ sku, name, accentBg, accentInk }: ProduceArtworkProps) {
  return (
    <div
      style={{ backgroundColor: accentBg }}
      className="relative flex aspect-square w-full items-center justify-center overflow-hidden rounded-lg border border-[#D8E4DE]/80"
    >
      <svg
        viewBox="0 0 120 120"
        className="h-24 w-24"
        role="img"
        aria-label={`${name} studio product preview`}
      >
        <circle cx="60" cy="60" r="40" fill="#FFFFFF" stroke="#D8E4DE" strokeWidth="2" />
        <path
          d="M44 65C44 52 54 44 64 44C73 44 80 51 80 61C80 73 70 82 58 82C49 82 44 74 44 65Z"
          fill={accentInk}
          fillOpacity="0.16"
          stroke={accentInk}
          strokeWidth="2.5"
        />
        <path
          d="M62 43C62 36 67 31 74 31"
          stroke="#075E46"
          strokeWidth="2.5"
          strokeLinecap="round"
        />
        <path d="M64 38C69 34 75 35 78 39C73 43 68 42 64 38Z" fill="#16794B" />
      </svg>
      <span className="qc-tabular absolute bottom-2 right-2 rounded-md border border-[#D8E4DE] bg-white/95 px-2 py-0.5 font-mono text-[10px] font-medium text-[#3C5750]">
        {sku}
      </span>
    </div>
  );
}
