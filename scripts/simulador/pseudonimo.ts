// scripts/simulador/pseudonimo.ts
//
// Troca telefone e nome do cliente por um pseudônimo ESTÁVEL ao carregar o espelho: o mesmo celular, com ou sem o
// nono dígito, vira o mesmo número falso (as duas formas continuam se achando), e as ligações entre tabelas não se
// perdem. Puro: sem rede, sem Deno.env.
import type { Linha } from "./postgrest.ts";

/** FNV-1a de 32 bits: determinístico, sem dependência. */
function hash(s: string): number {
  let h = 0x811c9dc5;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
  return h;
}

/**
 * Celular → celular falso no mesmo formato: mantém o "55", o DDD e o nono dígito (se havia) e troca os 8 últimos
 * por "9" + 7 dígitos do hash dos 8 originais. Fixo, vazio ou curto demais vira só dígitos do hash.
 */
export function pseudoTelefone(t: string | null | undefined): string | null | undefined {
  if (t == null || t === "") return t;
  const d = String(t).replace(/\D/g, "");
  if (d.length < 8) return String(hash(d) % 10 ** d.length).padStart(d.length, "0");
  const ultimos = d.slice(-8);
  const falso = "9" + String(hash(ultimos) % 10_000_000).padStart(7, "0");
  return d.slice(0, -8) + falso;
}

export function pseudoNome(semente: string): string {
  return `Cliente ${(hash(semente) % 46656).toString(36).padStart(3, "0")}`;
}

const CAMPOS_TELEFONE = new Set(["phone", "phone_secondary", "telefone", "passageiro_telefone", "passenger_phone"]);
const CAMPOS_NOME = new Set(["name", "passenger_name", "nome_informado", "passageiro_nome"]);

/** Troca, no lugar, telefones e nomes de pessoa de uma linha (e dos embutidos). `id` é a semente do nome. */
export function pseudonimizarLinha(l: Linha, tabela: string): Linha {
  const pessoa = ["customers", "reservations", "bot_casos", "reservation_drafts"].includes(tabela);
  for (const [k, v] of Object.entries(l)) {
    if (CAMPOS_TELEFONE.has(k) && (typeof v === "string" || v == null)) l[k] = pseudoTelefone(v);
    else if (pessoa && CAMPOS_NOME.has(k) && typeof v === "string" && v) l[k] = pseudoNome(`${l.id ?? ""}|${v}`);
  }
  return l;
}

/** Espelho inteiro (tabela → linhas). As tabelas de lugar e preço (users é a equipe) ficam como estão. */
export function pseudonimizar(tabelas: Record<string, Linha[]>): Record<string, Linha[]> {
  for (const [nome, linhas] of Object.entries(tabelas)) {
    if (nome === "users") continue;
    for (const l of linhas) pseudonimizarLinha(l, nome);
  }
  return tabelas;
}
