// supabase/functions/_shared/precoDoPedido.ts
//
// Preço do pedido, ponto por nome e lugares nas cidades: usados pelo atendente do WhatsApp e pelo Assistente.
// Módulo neutro (isolamento entre os motores, issue #841): código movido de agenteFerramentas.ts sem mudar comportamento.

import { povoadoDoCaminho } from "./grafia.ts";
import {
  bairroDaTabela,
  bairroParecido,
  precoDoLocalDeOutros,
  trechoDoPedido,
  precoDoBairroCadastrado,
  comoCobrarAVolta,
  bairroDeFonteIncerta,
} from "./agentePuro.ts";
import { resolverBairro } from "./bairroResolver.ts";
import type { LugarNasCidades } from "./rascunhoPuro.ts";
import { supabaseAdmin } from "./supabaseAdmin.ts";
import { whatsappService } from "./whatsappService.ts";

const semAcento = (s?: string | null) =>
  (s ?? "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim();

// biome-ignore lint/suspicious/noExplicitAny: linhas do banco
type Linha = any;

/** Acha o ponto por código ou nome (sem acento); devolve null se não existir naquela direção. */
export function acharPonto(pontos: Linha[], texto: unknown): Linha | null {
  const t = semAcento(String(texto ?? ""));
  if (!t) return null;
  return (
    pontos.find((p) => semAcento(p.code) === t) ??
    pontos.find((p) => semAcento(p.name) === t) ??
    pontos.find((p) => semAcento(p.name).includes(t) || t.includes(semAcento(p.name))) ??
    null
  );
}

/**
 * Preço unitário de um ponto: tabela do ponto, ou do bairro na busca em casa. Em Outros, o
 * local citado pode ter preço próprio (aeroporto, issue #263) — nunca "retorno do aeroporto".
 */
async function precoUnitario(
  ponto: Linha,
  bairro: string | null,
  endereco: string | null = null,
): Promise<{ ok: true; preco: number; incerto?: boolean } | { ok: false; erro: Record<string, unknown> }> {
  if (ponto.code === "outro") {
    const { data: locais } = await supabaseAdmin.from("boarding_spot_prices").select("local, price");
    const proprio = precoDoLocalDeOutros(endereco, locais ?? []);
    if (proprio != null) return { ok: true, preco: proprio };
  }
  if (ponto.price != null && Number(ponto.price) > 0) return { ok: true, preco: Number(ponto.price) };
  if (ponto.code === "busca") {
    if (!bairro && !endereco) {
      return { ok: false, erro: { codigo: "FALTA_BAIRRO", erro: "A busca em casa é cobrada por bairro: pergunte o bairro." } };
    }
    const { data } = await supabaseAdmin.from("neighborhood_pricing").select("neighborhood, price").order("neighborhood");
    let achado = bairro ? (bairroDaTabela(bairro, data ?? []) ?? bairroParecido(bairro, data ?? [])?.bairro ?? null) : null;
    let incerto = false;
    if (!achado) {
      // condomínio/residencial fora da tabela: memória de endereços e internet (issue #270)
      const deduzido = await resolverBairro([bairro, endereco].filter(Boolean).join(" "));
      incerto = bairroDeFonteIncerta(deduzido?.fonte);
      if (deduzido) achado = (data ?? []).find((b: Linha) => b.neighborhood === deduzido.bairro) ?? null;
    }
    if (!achado) {
      const talvez = [...new Set((await lugaresNoMapa(endereco ?? "")).flatMap((l) => l.bairros_provaveis ?? []))];
      return {
        ok: false,
        erro: {
          ...(talvez.length && { talvez_no_mapa: talvez, dica: "Palpite do mapa: PERGUNTE se é um desses bairros; não assuma." }),
          codigo: "BAIRRO_NAO_ATENDIDO",
          erro: bairro
            ? `O bairro "${bairro}" não está na tabela de busca em casa. Se for um bairro da lista com outro nome, use o nome exato; senão chame o atendente.`
            : "Não deu para saber o bairro pelo endereço: pergunte o bairro.",
          bairros_da_tabela: (data ?? []).map((b: Linha) => b.neighborhood),
        },
      };
    }
    // bairro cadastrado sem preço (issue #330): o dono preenche depois — nunca vira R$ 0
    const preco = precoDoBairroCadastrado(achado);
    return preco.ok && incerto ? { ...preco, incerto } : preco;
  }
  return {
    ok: false,
    erro: { codigo: "SEM_PRECO_NA_TABELA", erro: "Este ponto não tem preço na tabela do sistema." },
  };
}

export const semAcentoMinusculo = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

/** O valor por passagem deste pedido: compara onde sobe e onde desce e só então cai na tabela do ponto/bairro. */
export async function valorDoPedido(
  ponto: Linha,
  pedido: { bairro: string | null; endereco: string | null; desembarque: string },
): Promise<{ ok: true; preco: number; trecho?: string; incerto?: boolean } | { ok: false; erro: Record<string, unknown> }> {
  const { data: trechos } = await supabaseAdmin.from("route_fares").select("origem, destino, price");
  const trecho = trechoDoPedido([ponto.name, ponto.code, pedido.bairro, pedido.endereco], pedido.desembarque, trechos ?? []);
  if (trecho) return { ok: true, preco: Number(trecho.price), trecho: `${trecho.origem} a ${trecho.destino}` };

  // Palmeiral e Povoado Sozinho valem como Cantanhede de e para São Luís. Trecho só no interior (Volta que
  // desce lá, Ida que sobe lá) não tem valor cadastrado: quem diz é a equipe (issue #512)
  const naVolta = ponto.direction === "volta" || ["pirapemas", "cantanhede"].includes(String(ponto.code));
  const povoado = povoadoDoCaminho(naVolta ? pedido.desembarque : ponto.code === "outro" ? pedido.endereco : null, true);
  if (povoado) {
    return {
      ok: false,
      erro: { codigo: "TRECHO_SEM_VALOR", erro: `Não há valor cadastrado para esse trecho (${povoado.nome}). Não diga valor: chame o atendente.` },
    };
  }

  const cidade = await whatsappService.mencionaCidadeIntermediaria([pedido.desembarque, pedido.endereco, pedido.bairro]);
  // Campestre tem o mesmo valor de Pirapemas/Cantanhede (dono, 11/11): vale o preço do ponto
  if (cidade && semAcentoMinusculo(cidade) !== "campestre") {
    return {
      ok: false,
      erro: {
        codigo: "TRECHO_SEM_VALOR",
        erro: `Não há valor cadastrado para esse trecho (${cidade}). Não diga valor: chame o atendente.`,
      },
    };
  }
  // Volta: o valor é o do lugar onde deixamos o cliente, com a tabela da Ida (issue #349)
  if (naVolta) {
    const daVolta = await precoDaVoltaPeloDesembarque(pedido.desembarque);
    // bairro que não está na tabela: o valor do ponto é só a base, e não vale como certo (issue #525)
    if (daVolta === "sem_bairro") {
      const base = await precoUnitario(ponto, pedido.bairro, pedido.endereco);
      return base.ok ? { ...base, incerto: true } : base;
    }
    if (daVolta) return daVolta;
  }
  return precoUnitario(ponto, pedido.bairro, pedido.endereco);
}

/** Preço da Volta pelo desembarque (null = desembarque vago: fica o valor base do ponto). */
async function precoDaVoltaPeloDesembarque(
  desembarque: string,
): Promise<{ ok: true; preco: number; incerto?: boolean } | { ok: false; erro: Record<string, unknown> } | "sem_bairro" | null> {
  const como = comoCobrarAVolta(desembarque);
  if (!como) return null;
  const { data: pontosDaIda } = await supabaseAdmin
    .from("route_points")
    .select("code, name, price, direction")
    .eq("direction", "ida")
    .is("deleted_at", null);
  const daIda = (code: string) => ((pontosDaIda ?? []) as Linha[]).find((p) => p.code === code) ?? null;
  if (como.tipo === "ponto") {
    const p = daIda(como.code);
    return p && Number(p.price) > 0 ? { ok: true, preco: Number(p.price) } : null;
  }
  if (como.tipo === "outro") {
    const outro = daIda("outro");
    return outro ? precoUnitario(outro, null, desembarque) : null;
  }
  const { data } = await supabaseAdmin.from("neighborhood_pricing").select("neighborhood, price").order("neighborhood");
  let achado = bairroDaTabela(como.texto, data ?? []) ?? bairroParecido(como.texto, data ?? [])?.bairro ?? null;
  let incerto = false;
  if (!achado) {
    const deduzido = await resolverBairro(como.texto).catch(() => null);
    // a pesquisa na internet acha numa hora e não acha na outra: não mexe em valor já gravado (issue #525)
    incerto = bairroDeFonteIncerta(deduzido?.fonte);
    if (deduzido) achado = (data ?? []).find((b: Linha) => b.neighborhood === deduzido.bairro) ?? null;
  }
  // lugar que não deu para ligar a um bairro: fica o valor base (a equipe confere)
  if (!achado) return "sem_bairro";
  const preco = precoDoBairroCadastrado(achado);
  return preco.ok && incerto ? { ...preco, incerto } : preco;
}

/**
 * Em que cidade(s) aparece cada lugar citado (rua, ponto de referência, casa de alguém,
 * povoado) e com o que ele anda junto. Base que aprende com as reservas (issue #274). Melhor esforço.
 */
export async function lugaresNasCidades(texto: string | null | undefined): Promise<LugarNasCidades[]> {
  if (!texto || String(texto).trim().length < 3) return [];
  const { data, error } = await supabaseAdmin.rpc("fn_lugares_no_texto", { p_texto: String(texto).slice(0, 300) });
  if (error) {
    console.log(JSON.stringify({ evento: "bot_aviso", aviso: "lugares_nao_consultados", erro: error.message.slice(0, 200) }));
    return [];
  }
  return (data ?? []) as LugarNasCidades[];
}

/** Ruas, bairros e referências do OpenStreetMap (© OpenStreetMap contributors, ODbL). Só para perguntar: nunca decide. */
export async function lugaresNoMapa(texto: string): Promise<Linha[]> {
  if (texto.trim().length < 3) return [];
  const { data } = await supabaseAdmin.rpc("fn_osm_no_texto", { p_texto: texto.slice(0, 300) });
  return (data ?? []) as Linha[];
}

