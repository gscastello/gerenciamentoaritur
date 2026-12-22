// Números de teste da equipe (issue #825): regras PURAS, sem rede nem banco.
// settings.numeros_de_teste = {"numeros": ["5598000000000", ...]}. Ausente ou vazio = ninguém.
import { variantesTelefone } from "./telefone.ts";

export type ConfigNumerosDeTeste = { numeros?: unknown } | null | undefined;

/** O telefone está na lista de teste (com ou sem o nono dígito)? Lista ausente ou malformada = não. */
export function ehNumeroDeTeste(cfg: ConfigNumerosDeTeste, telefone: string | null | undefined): boolean {
  if (!telefone || !Array.isArray(cfg?.numeros)) return false;
  const dele = new Set(variantesTelefone(telefone));
  return cfg.numeros.some((n) => variantesTelefone(String(n)).some((v) => dele.has(v)));
}

/** O gasto do dia (US$) já bateu o teto do piloto? Teto inválido cai no padrão de US$ 1. */
export function passouDoTetoDoDia(custos: (number | string | null)[], teto: unknown): boolean {
  const limite = Number.isFinite(Number(teto)) && Number(teto) > 0 ? Number(teto) : 1;
  return custos.reduce<number>((soma, c) => soma + (Number(c) || 0), 0) >= limite;
}
