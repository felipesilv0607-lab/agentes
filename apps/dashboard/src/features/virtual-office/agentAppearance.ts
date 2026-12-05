/**
 * Aparência dos personagens do escritório 3D, por agente do catálogo.
 *
 * Apenas representação visual: nada aqui altera id, nome, papel, permissões ou
 * estado. Cada agente combina uma silhueta de cabelo, uma roupa e um objeto de
 * trabalho ligados à sua função, para que os nove sejam distinguíveis mesmo sem
 * o rótulo. A cor principal da roupa é a `accentColor` do catálogo.
 * `Record<CatalogAgentId, …>` obriga uma aparência para todo agente do catálogo.
 */

import type { CatalogAgentId } from "../../data/agentCatalog";

export type HairStyle =
  | "side-part"
  | "spiky"
  | "top-bun"
  | "cap"
  | "ponytail"
  | "afro"
  | "beanie"
  | "bob"
  | "long-headband";

export type Outfit =
  | "blazer"
  | "hoodie"
  | "cardigan"
  | "tactical"
  | "turtleneck"
  | "lab-coat"
  | "flannel"
  | "tee"
  | "bomber";

export type HeadAccessory = "headset" | "neck-headphones" | "round-glasses" | "none" | "square-glasses" | "pencil" | "beard";

/** Objeto sobre a mesa que remete à função. */
export type DeskProp =
  | "kanban-board"
  | "code-mug"
  | "magnifier"
  | "shield-terminal"
  | "blueprint"
  | "checklist"
  | "server-rack"
  | "books"
  | "palette";

/** Emblema no peito. */
export type Emblem = "star" | "brackets" | "eye" | "shield" | "compass" | "check" | "gear" | "page" | "access";

export interface AgentAppearance {
  /** Sigla curta e única (chips da cena, seletor e inspetor). */
  badge: string;
  hair: HairStyle;
  hairColor: string;
  skin: string;
  outfit: Outfit;
  /** Cor secundária da roupa (gola, detalhes). */
  trim: string;
  pants: string;
  head: HeadAccessory;
  /** Segundo acessório opcional (ex.: óculos + barba). */
  headExtra?: HeadAccessory;
  deskProp: DeskProp;
  emblem: Emblem;
}

export const agentAppearance: Record<CatalogAgentId, AgentAppearance> = {
  coordinator: {
    badge: "CO",
    hair: "side-part",
    hairColor: "#3b2a24",
    skin: "#f0c6a4",
    outfit: "blazer",
    trim: "#e8c46c",
    pants: "#2a3446",
    head: "headset",
    deskProp: "kanban-board",
    emblem: "star",
  },
  developer: {
    badge: "DEV",
    hair: "spiky",
    hairColor: "#1f1b24",
    skin: "#a86b48",
    outfit: "hoodie",
    trim: "#2d6f60",
    pants: "#2f3a4f",
    head: "neck-headphones",
    deskProp: "code-mug",
    emblem: "brackets",
  },
  "code-reviewer": {
    badge: "CR",
    hair: "top-bun",
    hairColor: "#6b4430",
    skin: "#f3d2b8",
    outfit: "cardigan",
    trim: "#efe7f8",
    pants: "#3a3550",
    head: "round-glasses",
    deskProp: "magnifier",
    emblem: "eye",
  },
  "security-reviewer": {
    badge: "SEC",
    hair: "cap",
    hairColor: "#141820",
    skin: "#5c3a24",
    outfit: "tactical",
    trim: "#d6a45e",
    pants: "#1e2530",
    head: "none",
    deskProp: "shield-terminal",
    emblem: "shield",
  },
  architect: {
    badge: "ARQ",
    hair: "ponytail",
    hairColor: "#c98b4a",
    skin: "#e5b08c",
    outfit: "turtleneck",
    trim: "#2f5d73",
    pants: "#26313f",
    head: "square-glasses",
    deskProp: "blueprint",
    emblem: "compass",
  },
  "qa-engineer": {
    badge: "QA",
    hair: "afro",
    hairColor: "#24180f",
    skin: "#7a4a2e",
    outfit: "lab-coat",
    trim: "#e2788d",
    pants: "#34405a",
    head: "none",
    deskProp: "checklist",
    emblem: "check",
  },
  "devops-engineer": {
    badge: "OPS",
    hair: "beanie",
    hairColor: "#8a5a35",
    skin: "#d9a37f",
    outfit: "flannel",
    trim: "#3f5f2a",
    pants: "#3b3328",
    head: "beard",
    deskProp: "server-rack",
    emblem: "gear",
  },
  "documentation-engineer": {
    badge: "DOC",
    hair: "bob",
    hairColor: "#2b2232",
    skin: "#c68e65",
    outfit: "tee",
    trim: "#a8922e",
    pants: "#2c3a52",
    head: "pencil",
    deskProp: "books",
    emblem: "page",
  },
  "accessibility-ux-reviewer": {
    badge: "UX",
    hair: "long-headband",
    hairColor: "#a23e48",
    skin: "#f6dcc6",
    outfit: "bomber",
    trim: "#2d7d76",
    pants: "#29344a",
    head: "none",
    deskProp: "palette",
    emblem: "access",
  },
};

/** Aparência neutra para um id fora do catálogo (o runtime nunca deveria enviar um). */
export const fallbackAppearance: AgentAppearance = {
  badge: "AG",
  hair: "side-part",
  hairColor: "#2b2f3a",
  skin: "#e0b493",
  outfit: "tee",
  trim: "#5b6b82",
  pants: "#2a3446",
  head: "none",
  deskProp: "code-mug",
  emblem: "star",
};

export function appearanceFor(agentId: string): AgentAppearance {
  // `Object.hasOwn` evita herdar chaves do protótipo (ex.: um id "constructor").
  return Object.hasOwn(agentAppearance, agentId)
    ? (agentAppearance as Record<string, AgentAppearance>)[agentId] ?? fallbackAppearance
    : fallbackAppearance;
}
