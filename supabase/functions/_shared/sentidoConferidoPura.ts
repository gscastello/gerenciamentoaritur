// supabase/functions/_shared/sentidoConferidoPura.ts
//
// SENTIDO CONFERIDO PELO LUGAR (issue #629) — PURO, sem rede. A IA diz o sentido; aqui o código só
// CONFERE contra o lado real de cada lugar (São Luís x interior) e a ordem das paradas (AGENTS.md §8).
// Rua que se repete nas duas cidades (lado "ambiguo") sem cidade dita nunca vira Ida calada: pergunta.
// Os `lados` chegam prontos (banco: fn_lugares_no_texto, bairros, pontos). Sem regra de frase.

import { ORDEM_DA_IDA, sentidoDoTrecho } from "./pedidoDoCliente.ts";

type Parada = (typeof ORDEM_DA_IDA)[number];
export type LadoDoLugar = "sao_luis" | "interior" | "ambiguo" | "desconhecido";
export type Sentido = "ida" | "volta";

export type LadosDoItem = {
  embarque: LadoDoLugar;
  desembarque: LadoDoLugar;
  /** parada da rota quando o lugar é uma delas (ex.: "cantanhede"); decide entre dois lugares do interior */
  embarqueParada?: Parada | null;
  desembarqueParada?: Parada | null;
  /** o cliente disse a cidade do lugar ambíguo (ou é costume dele) */
  cidadeDita?: boolean;
};

export type SentidoConferido =
  | { veredito: "certo"; sentido: Sentido }
  | { veredito: "errado"; sentidoCerto: Sentido; motivo: string }
  | { veredito: "perguntar"; motivo: string };

/** O sentido que o lugar impõe; null = não dá para provar. */
function sentidoPeloLugar(l: LadosDoItem): { sentido: Sentido } | { motivo: string } {
  const { embarque: e, desembarque: d } = l;
  // Pirapemas é a ponta da rota: quem desce lá e não sobe lá só pode estar na Ida
  if (l.desembarqueParada === "pirapemas" && l.embarqueParada !== "pirapemas" && e !== "interior") return { sentido: "ida" };
  // quem desce em São Luís não sobe lá: a rua repetida é do interior
  if (!l.cidadeDita && d !== "sao_luis" && (e === "ambiguo" || (e === "desconhecido" && d === "ambiguo"))) {
    return { motivo: "lugar existe nas duas cidades e a cidade não foi dita" };
  }
  if (e === "interior" && d === "interior") {
    const s = l.embarqueParada && l.desembarqueParada ? sentidoDoTrecho(l.embarqueParada, l.desembarqueParada) : null;
    return s ? { sentido: s } : { motivo: "embarque e desembarque no interior sem ordem de paradas" };
  }
  if (e === "sao_luis" && d !== "sao_luis") return { sentido: "ida" };
  // quem sobe numa cidade do caminho sem dizer onde desce pode ir para os dois lados (Ida de Bacabeira existe)
  const noMeio = !!l.embarqueParada && l.embarqueParada !== "pirapemas" && l.embarqueParada !== "cantanhede";
  if (e === "interior" && d !== "sao_luis" && noMeio) return { motivo: "os lugares não provam o sentido" };
  if (e === "interior" && d !== "interior") return { sentido: "volta" };
  if (e === "desconhecido" || e === "ambiguo") {
    if (d === "sao_luis") return { sentido: "volta" };
    // descer numa cidade do caminho sem saber onde sobe: a Volta também passa por lá
    const desceNoMeio = !!l.desembarqueParada && l.desembarqueParada !== "pirapemas" && l.desembarqueParada !== "cantanhede";
    if (d === "interior" && !desceNoMeio) return { sentido: "ida" };
  }
  return { motivo: "os lugares não provam o sentido" };
}

export function conferirSentido(item: { sentido: Sentido }, lados: LadosDoItem): SentidoConferido {
  const r = sentidoPeloLugar(lados);
  if ("motivo" in r) return { veredito: "perguntar", motivo: r.motivo };
  if (r.sentido === item.sentido) return { veredito: "certo", sentido: item.sentido };
  return { veredito: "errado", sentidoCerto: r.sentido, motivo: `o lugar do embarque pede ${r.sentido}` };
}
