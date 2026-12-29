import type { ReactNode } from "react";
import type { DataSourceKind } from "../services/observability/types.ts";

/**
 * Selo único de fonte de dados. A cor identifica a fonte (DEMO âmbar, LOCAL
 * verde, PUBLICADO azul) e o texto sempre a nomeia — a cor nunca é o único sinal.
 */
export function SourceBadge({
  source,
  children,
  tone,
  role,
  ariaLabel,
}: {
  source: DataSourceKind;
  children: ReactNode;
  /** Sobrepõe a cor da fonte (ex.: conexão offline). */
  tone?: "danger" | "warning" | "success" | "neutral";
  role?: "status";
  ariaLabel?: string;
}) {
  const className = `source-badge ${tone ? `tone-${tone}` : `source-${source}`}`;
  return (
    <span className={className} role={role} aria-label={ariaLabel}>
      <i aria-hidden="true" />
      {children}
    </span>
  );
}
