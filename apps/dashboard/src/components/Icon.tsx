/**
 * Ícones de traço próprios do Agente.s (SVG inline, sem dependência nem asset
 * externo; compatíveis com a CSP `img-src 'self'`). Sempre decorativos: o texto
 * ao lado é que carrega o significado.
 */

export type IconName =
  | "monitoring"
  | "security"
  | "workflow"
  | "audit"
  | "office"
  | "pulse"
  | "info"
  | "alert"
  | "events"
  | "clock"
  | "user"
  | "shield"
  | "layers"
  | "chat"
  | "check"
  | "server";

const paths: Record<IconName, string> = {
  monitoring: "M3 5h18v12H3z M8 21h8 M12 17v4 M7 13l3-3 3 2 4-5",
  security: "M12 3l8 3v6c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V6z M9 12l2 2 4-4",
  workflow: "M5 6h10 M12 3l3 3-3 3 M19 18H9 M12 15l-3 3 3 3 M19 6v0 M5 18v0",
  audit: "M7 3h7l5 5v13H7z M14 3v5h5 M10 12h6 M10 16h6",
  office: "M3 20h18 M5 20V9l7-5 7 5v11 M9 20v-5h6v5 M9 11h.01 M15 11h.01",
  pulse: "M3 12h4l3-7 4 14 3-7h4",
  info: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M12 11v5 M12 8h.01",
  alert: "M12 3l10 18H2z M12 10v4 M12 17.5h.01",
  events: "M4 6h16 M4 12h16 M4 18h10",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M12 7v5l3 2",
  user: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6",
  shield: "M12 3l8 3v6c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V6z",
  layers: "M12 3l9 5-9 5-9-5z M3 13l9 5 9-5",
  chat: "M4 5h16v11H9l-5 4z M8 10h8 M8 13h5",
  check: "M5 12l4 4 10-10",
  server: "M4 4h16v6H4z M4 14h16v6H4z M8 7h.01 M8 17h.01",
};

export function Icon({ name, size = 18, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg
      className={className ? `icon ${className}` : "icon"}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={paths[name]} />
    </svg>
  );
}
