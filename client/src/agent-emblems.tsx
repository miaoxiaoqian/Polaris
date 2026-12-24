import type { ReactElement } from "react";

export type EmblemAccent =
  | "gold"
  | "sapphire"
  | "emerald"
  | "indigo"
  | "amethyst"
  | "burgundy"
  | "cerulean"
  | "amber"
  | "slate";

export type AgentEmblem = {
  id: string;
  accent: EmblemAccent;
  render: () => ReactElement;
};

const base = {
  viewBox: "0 0 24 24",
  fill: "none",
  "aria-hidden": true as const,
};

// Polaris Monolith precision sigils: obsidian-backed architectural and celestial
// instruments sharing the visual grammar of relay-mark.svg.
// Specific variants precede broader matches so sibling agents never collide.
const NAMED_EMBLEMS: readonly { match: RegExp; emblem: AgentEmblem }[] = [
  {
    // 自动调度 / Dispatcher — Polaris Sovereign Astrolabe
    match: /调度|dispatch|router|路由|中枢/i,
    emblem: {
      id: "dispatch",
      accent: "gold",
      render: () => (
        <svg {...base}>
          <circle cx="12" cy="12" r="7.6" stroke="var(--emblem-secondary)" strokeWidth="1.05"/>
          <path d="M12 4.4L13.7 10.3L19.6 12L13.7 13.7L12 19.6L10.3 13.7L4.4 12L10.3 10.3Z" fill="currentColor" fillOpacity="0.08" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="miter"/>
          <path d="M12 4.4L13.7 10.3L12 12Z" fill="var(--emblem-metal)"/>
        </svg>
      ),
    },
  },
  {
    // Codex CLI · mini — Machined Instrument Prompt
    match: /codex.*cli|cli.*codex|\bterminal\b|终端/i,
    emblem: {
      id: "codex-cli",
      accent: "emerald",
      render: () => (
        <svg {...base}>
          <path d="M5 5.5H19" stroke="var(--emblem-secondary)" strokeWidth="1"/>
          <path d="M5.5 8.5L10.8 12.6L5.5 16.7" stroke="currentColor" strokeWidth="1.5" strokeLinecap="square" strokeLinejoin="miter"/>
          <rect x="12.4" y="15.3" width="6.2" height="1.6" fill="var(--emblem-metal)"/>
        </svg>
      ),
    },
  },
  {
    // Codex 桌面版 · MacBook — Rangefinder Caliper Aperture
    match: /codex.*(桌面|desktop|app|macbook)|codex|代码|claude|kimi|deepseek/i,
    emblem: {
      id: "codex-desktop",
      accent: "sapphire",
      render: () => (
        <svg {...base}>
          <path d="M8.8 6.8L4.4 12L8.8 17.2" stroke="currentColor" strokeWidth="1.45" strokeLinecap="square" strokeLinejoin="miter"/>
          <path d="M15.2 6.8L19.6 12L15.2 17.2" stroke="var(--emblem-secondary)" strokeWidth="1.45" strokeLinecap="square" strokeLinejoin="miter"/>
          <path d="M12 6.2V17.8" stroke="var(--emblem-metal)" strokeWidth="1.35" strokeLinecap="square"/>
          <path d="M12 10.4L13.6 12L12 13.6L10.4 12Z" fill="currentColor"/>
        </svg>
      ),
    },
  },
  {
    // Astra · 开发 — Isometric Architectural Prism
    match: /astra|开发|dev|build|架构/i,
    emblem: {
      id: "dev",
      accent: "indigo",
      render: () => (
        <svg {...base}>
          <path d="M12 4.6L18.4 8.3L12 12L5.6 8.3Z" fill="var(--emblem-metal)" fillOpacity="0.18"/>
          <path d="M12 4.6L18.4 8.3V15.7L12 19.4L5.6 15.7V8.3Z" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="miter"/>
          <path d="M5.6 8.3L12 12L18.4 8.3M12 12V19.4" stroke="var(--emblem-secondary)" strokeWidth="1.15" strokeLinejoin="miter"/>
          <path d="M12 4.6L18.4 8.3L12 12" stroke="var(--emblem-metal)" strokeWidth="1.35" strokeLinejoin="miter"/>
        </svg>
      ),
    },
  },
  {
    // Neon · 跨机复核 — Dual-Host Interferometer Lozenges
    match: /跨机.*(复核|review|audit|校验)|cross.*review/i,
    emblem: {
      id: "review-cross",
      accent: "amethyst",
      render: () => (
        <svg {...base}>
          <path d="M12 8.8L15.2 12L12 15.2L8.8 12Z" fill="var(--emblem-metal)" fillOpacity="0.20"/>
          <path d="M9.4 6.2L15.2 12L9.4 17.8L3.6 12Z" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="miter"/>
          <path d="M14.6 6.2L20.4 12L14.6 17.8L8.8 12Z" stroke="var(--emblem-secondary)" strokeWidth="1.35" strokeLinejoin="miter"/>
          <rect x="11.2" y="11.2" width="1.6" height="1.6" transform="rotate(45 12 12)" fill="var(--emblem-metal)"/>
        </svg>
      ),
    },
  },
  {
    // Neon · 本机复核 — Optical Calibration Reticle
    match: /neon|本机.*复核|复核|review|audit|校验|审查/i,
    emblem: {
      id: "review-local",
      accent: "burgundy",
      render: () => (
        <svg {...base}>
          <path d="M5.2 8.6V5.2H8.6M15.4 5.2H18.8V8.6M18.8 15.4V18.8H15.4M8.6 18.8H5.2V15.4" stroke="var(--emblem-secondary)" strokeWidth="1.2" strokeLinecap="square" strokeLinejoin="miter"/>
          <path d="M12 7.2L16.8 12L12 16.8L7.2 12Z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="miter"/>
          <rect x="11.1" y="11.1" width="1.8" height="1.8" transform="rotate(45 12 12)" fill="var(--emblem-metal)"/>
        </svg>
      ),
    },
  },
  {
    // Hermes — Supersonic Delta Vector
    match: /hermes|赫尔墨斯|信使|relay/i,
    emblem: {
      id: "relay",
      accent: "cerulean",
      render: () => (
        <svg {...base}>
          <path d="M6.2 18.2L13.4 12.6" stroke="var(--emblem-secondary)" strokeWidth="1.25" strokeLinecap="square"/>
          <path d="M5.4 15.6L18.2 5.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="square"/>
          <path d="M11.6 5.8H18.2V12.4" stroke="var(--emblem-metal)" strokeWidth="1.5" strokeLinecap="square" strokeLinejoin="miter"/>
        </svg>
      ),
    },
  },
  {
    // WorkBuddy — Interlocking Architectural Monolith
    match: /workbuddy|buddy|搭档|协作|team/i,
    emblem: {
      id: "buddy",
      accent: "amber",
      render: () => (
        <svg {...base}>
          <rect x="5" y="5" width="8.6" height="8.6" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="miter"/>
          <rect x="10.4" y="10.4" width="8.6" height="8.6" stroke="var(--emblem-secondary)" strokeWidth="1.35" strokeLinejoin="miter"/>
          <rect x="10.4" y="10.4" width="3.2" height="3.2" fill="var(--emblem-metal)"/>
        </svg>
      ),
    },
  },
  {
    // ♾️ / ∞ — Precision Over-Under Möbius Loop (covers both U+267E and U+221E)
    match: /♾|∞|infinity|无限|loop/i,
    emblem: {
      id: "infinity",
      accent: "slate",
      render: () => (
        <svg {...base}>
          <path d="M10.2 10.2C8.9 8.9 7.8 8.4 6.6 8.4C4.9 8.4 3.8 9.8 3.8 12C3.8 14.2 4.9 15.6 6.6 15.6C9.2 15.6 14.8 8.4 17.4 8.4C19.1 8.4 20.2 9.8 20.2 12C20.2 14.2 19.1 15.6 17.4 15.6C16.2 15.6 15.1 15.1 13.8 13.8" stroke="var(--emblem-secondary)" strokeWidth="1.4" strokeLinecap="square"/>
          <path d="M10.2 10.2L13.8 13.8" stroke="var(--emblem-metal)" strokeWidth="1.55" strokeLinecap="square"/>
          <path d="M9.6 14.4C8.5 15.2 7.5 15.6 6.6 15.6C4.9 15.6 3.8 14.2 3.8 12C3.8 9.8 4.9 8.4 6.6 8.4C7.5 8.4 8.5 8.8 9.6 9.6M14.4 9.6C15.5 8.8 16.5 8.4 17.4 8.4C19.1 8.4 20.2 9.8 20.2 12C20.2 14.2 19.1 15.6 17.4 15.6C16.5 15.6 15.5 15.2 14.4 14.4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="square"/>
        </svg>
      ),
    },
  },
];

// Polaris Monolith precision fallback pool (8 distinct sigils)
const FALLBACK_EMBLEMS: readonly AgentEmblem[] = [
  {
    // Compass — Meridian Dial
    id: "compass",
    accent: "gold",
    render: () => (
      <svg {...base}>
        <circle cx="12" cy="12" r="7.5" stroke="var(--emblem-secondary)" strokeWidth="1.15"/>
        <path d="M12 5.2L13.8 12L12 12Z" fill="var(--emblem-metal)"/>
        <path d="M12 5.2L10.2 12L12 18.8L13.8 12Z" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="miter"/>
      </svg>
    ),
  },
  {
    // Layers — Stratum Plates
    id: "layers",
    accent: "indigo",
    render: () => (
      <svg {...base}>
        <path d="M12 4.8L19 8.7L12 12.6L5 8.7Z" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="miter"/>
        <path d="M5 12.8L12 16.7L19 12.8" stroke="var(--emblem-secondary)" strokeWidth="1.25" strokeLinejoin="miter"/>
        <path d="M5 16.1L12 20L19 16.1" stroke="var(--emblem-metal)" strokeWidth="1.3" strokeLinejoin="miter"/>
      </svg>
    ),
  },
  {
    // Pulse — Beacon Aperture
    id: "pulse",
    accent: "emerald",
    render: () => (
      <svg {...base}>
        <circle cx="12" cy="12" r="7.6" stroke="var(--emblem-secondary)" strokeWidth="1.1"/>
        <circle cx="12" cy="12" r="4.4" stroke="currentColor" strokeWidth="1.35"/>
        <rect x="10.9" y="10.9" width="2.2" height="2.2" transform="rotate(45 12 12)" fill="var(--emblem-metal)"/>
      </svg>
    ),
  },
  {
    // Prism — Optical Trihedral
    id: "prism",
    accent: "amethyst",
    render: () => (
      <svg {...base}>
        <path d="M12 4.6L19.4 17.8H4.6Z" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="miter"/>
        <path d="M12 4.6V17.8" stroke="var(--emblem-secondary)" strokeWidth="1.15"/>
        <path d="M12 4.6L19.4 17.8H12Z" fill="var(--emblem-metal)" fillOpacity="0.18"/>
      </svg>
    ),
  },
  {
    // Folio — Twin Index Leaves
    id: "folio",
    accent: "sapphire",
    render: () => (
      <svg {...base}>
        <path d="M4.8 6.2H12V18.2H4.8Z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="miter"/>
        <path d="M12 6.2H19.2V18.2H12Z" stroke="var(--emblem-secondary)" strokeWidth="1.3" strokeLinejoin="miter"/>
        <path d="M12 6.2V18.2" stroke="var(--emblem-metal)" strokeWidth="1.5"/>
      </svg>
    ),
  },
  {
    // Shield — Faceted Bastion
    id: "shield",
    accent: "burgundy",
    render: () => (
      <svg {...base}>
        <path d="M12 4.4L18.4 7V12.2L12 19.6L5.6 12.2V7Z" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="miter"/>
        <path d="M12 4.4V19.6" stroke="var(--emblem-secondary)" strokeWidth="1.15"/>
        <path d="M12 8.6L13.8 11.4L12 14.2L10.2 11.4Z" fill="var(--emblem-metal)"/>
      </svg>
    ),
  },
  {
    // Orbit — Eccentric Ring & Satellite
    id: "orbit",
    accent: "cerulean",
    render: () => (
      <svg {...base}>
        <circle cx="12" cy="12" r="7.2" stroke="var(--emblem-secondary)" strokeWidth="1.15"/>
        <path d="M6.4 9.2A6.2 6.2 0 0 1 17.6 9.2" stroke="currentColor" strokeWidth="1.45" strokeLinecap="square"/>
        <rect x="16" y="7.6" width="2.4" height="2.4" transform="rotate(45 17.2 8.8)" fill="var(--emblem-metal)"/>
      </svg>
    ),
  },
  {
    // Spark — Companion Star
    id: "spark",
    accent: "amber",
    render: () => (
      <svg {...base}>
        <path d="M12 4.8L13.4 10.6L19.2 12L13.4 13.4L12 19.2L10.6 13.4L4.8 12L10.6 10.6Z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="miter"/>
        <path d="M12 4.8L13.4 10.6L12 12Z" fill="var(--emblem-metal)"/>
        <rect x="16.8" y="5.6" width="1.6" height="1.6" transform="rotate(45 17.6 6.4)" fill="var(--emblem-secondary)"/>
      </svg>
    ),
  },
];

function hashIndex(seed: string, mod: number): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % mod;
}

export function resolveAgentEmblem(avatarId: string, agentName?: string, seed?: string): AgentEmblem {
  if (agentName) {
    const trimmed = agentName.trim();
    for (const entry of NAMED_EMBLEMS) {
      if (entry.match.test(trimmed)) return entry.emblem;
    }
  }
  const key = seed || agentName || avatarId;
  return FALLBACK_EMBLEMS[hashIndex(key, FALLBACK_EMBLEMS.length)]!;
}
