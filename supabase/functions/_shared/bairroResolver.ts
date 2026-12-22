// supabase/functions/_shared/bairroResolver.ts
//
// Em que bairro fica um endereço que não está na tabela de preços (issue #270)?
// O cliente costuma citar o condomínio/residencial ("Residencial Colinas") em
// vez do bairro, e a busca em casa é cobrada pelo bairro. Ordem (issue #297):
//   0) um bairro da tabela escrito no próprio endereço ("…, Estrada da Maioba");
//   1) a memória de endereços (bairro_aliases: confirmados pela equipe/dono ou já
//      descobertos antes) — sem custo;
//   1b) a base de lugares de São Luís (sao_luis_lugares: aprende com cada busca em
//      casa confirmada, como cidade_lugares em Pirapemas/Cantanhede) — sem custo;
//   1c) a localização enviada, pelas localizações de buscas já confirmadas (#807);
//   2) o que a antiga pesquisa na internet já respondeu (bot_leituras_memo). A
//      pesquisa em si saiu para não gastar API: sem achado, segue sem bairro.
// Nada aqui inventa preço: o valor continua sendo o do bairro na tabela.
// Melhor esforço: falha aqui nunca derruba o atendimento.

import { apelidosOrfaos, bairroDaTabela, bairroPelosLugares, bairroPorApelido, type LugarDeSaoLuis } from "./agentePuro.ts";
import { coordenadasDoTexto, ultimaLocalizacaoDaConversa } from "./chatwootPayload.ts";
import { supabaseAdmin } from "./supabaseAdmin.ts";

function evento(nome: string, dados: Record<string, unknown>) {
  console.log(JSON.stringify({ evento: nome, ...dados }));
}

export type BairroDeduzido = { bairro: string; fonte: "texto" | "memoria" | "memoria_nao_confirmada" | "lugares" | "localizacao" | "internet"; evidencia: string | null };

// biome-ignore lint/suspicious/noExplicitAny: resposta externa da API
type Bloco = Record<string, any>;

/**
 * Bairro da tabela para um endereço que não bate com nenhum bairro dela.
 * `texto`: o que o cliente disse (residencial, condomínio, rua…).
 */
export async function resolverBairro(texto: string | null | undefined, conversa?: number, textosDaConversa: string[] = []): Promise<BairroDeduzido | null> {
  const t = String(texto ?? "").trim();
  if (t.length < 4) return null;
  try {
    const [{ data: tabela }, { data: apelidos }] = await Promise.all([
      supabaseAdmin.from("neighborhood_pricing").select("neighborhood").order("neighborhood"),
      supabaseAdmin.from("bairro_aliases").select("apelido, bairro, confirmado"),
    ]);
    const bairros = (tabela ?? []).map((b: Bloco) => String(b.neighborhood));
    // o próprio endereço cita um bairro da tabela (o mais longo): é ele
    const escrito = bairroDaTabela(t, tabela ?? []);
    if (escrito) return { bairro: String(escrito.neighborhood), fonte: "texto", evidencia: null };

    const daMemoria = bairroPorApelido(t, apelidos ?? []);
    if (daMemoria && bairros.includes(daMemoria)) {
      // só vale como certo se o apelido foi confirmado; senão o bot pergunta "é X?" (issue #825)
      const confirmado = bairroPorApelido(t, (apelidos ?? []).filter((a: Bloco) => a.confirmado === true)) === daMemoria;
      const fonte = confirmado ? "memoria" : "memoria_nao_confirmada";
      evento("bot_bairro_deduzido", { conversa: conversa ?? null, fonte, bairro: daMemoria });
      return { bairro: daMemoria, fonte, evidencia: null };
    }
    // só log: o apelido existe, mas o bairro de destino saiu da tabela (medido em rpc_bairros_sem_mapeamento)
    const orfaos = daMemoria ? apelidosOrfaos(daMemoria, bairros, apelidos ?? []) : null;
    if (orfaos) evento("bot_bairro_nao_resolvido", { conversa: conversa ?? null, fonte: "orfao", bairro_destino: daMemoria, apelidos: orfaos });

    // os lugares de São Luís que a operação já conhece (issue #297)
    const { data: lugares } = await supabaseAdmin.rpc("fn_bairro_pelo_endereco", { p_texto: t });
    const pelosLugares = bairroPelosLugares((lugares ?? []) as LugarDeSaoLuis[]);
    if (pelosLugares && bairros.includes(pelosLugares.bairro)) {
      evento("bot_bairro_deduzido", { conversa: conversa ?? null, fonte: "lugares", bairro: pelosLugares.bairro });
      return {
        bairro: pelosLugares.bairro,
        fonte: "lugares",
        evidencia: `${pelosLugares.lugar} (${pelosLugares.confirmado ? "confirmado pela equipe" : `${pelosLugares.vezes} reserva(s)`})`,
      };
    }

    const gps = coordenadasDoTexto(t) ?? ultimaLocalizacaoDaConversa(textosDaConversa);
    if (gps) {
      const { data: perto } = await supabaseAdmin.rpc("fn_bairro_pela_localizacao", { p_lat: gps.lat, p_lng: gps.lng });
      if (typeof perto === "string" && bairros.includes(perto)) {
        evento("bot_bairro_deduzido", { conversa: conversa ?? null, fonte: "localizacao", bairro: perto });
        return { bairro: perto, fonte: "localizacao", evidencia: null };
      }
    }

    // respostas já pagas da antiga pesquisa na internet (issue #537)
    const chave = `bairro:${t.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().slice(0, 200)}`;
    const { data: guardada } = await supabaseAdmin.from("bot_leituras_memo").select("pedidos").eq("chave", chave).maybeSingle();
    const g = (guardada?.pedidos ?? {}) as { bairro?: string | null; evidencia?: string | null };
    return g.bairro && bairros.includes(g.bairro) ? { bairro: g.bairro, fonte: "internet", evidencia: g.evidencia ?? null } : null;
  } catch (err) {
    evento("bot_aviso", { aviso: "bairro_nao_resolvido", conversa: conversa ?? null, erro: String(err).slice(0, 300) });
    return null;
  }
}

/** Texto do aviso que vai para o "Conferir" do rascunho. */
export function avisoDoBairro(original: string, d: BairroDeduzido): string {
  if (d.fonte === "texto") return `Bairro escrito no endereço: ${d.bairro}.`;
  if (d.fonte === "memoria") return `Bairro pela memória de endereços: ${original} fica no ${d.bairro}.`;
  if (d.fonte === "memoria_nao_confirmada") return `Bairro por palpite da memória de endereços (não confirmado): ${original} talvez fique no ${d.bairro}. Confira.`;
  if (d.fonte === "lugares") return `Bairro pelos lugares de São Luís: ${d.evidencia} fica no ${d.bairro}. Confira.`;
  if (d.fonte === "localizacao") return `Bairro pela localização enviada: ${d.bairro}, por buscas já feitas ali perto. Confira.`;
  return `Bairro deduzido pela internet: ${original} fica no ${d.bairro}. Confira.`;
}
