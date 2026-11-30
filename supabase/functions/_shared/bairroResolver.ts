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
//   2) pesquisa na internet com a ferramenta web_search da API do Claude, que só
//      pode responder um bairro da tabela de preços. O achado vai para a memória
//      como fonte 'internet', a conferir.
// Nada aqui inventa preço: o valor continua sendo o do bairro na tabela.
// Melhor esforço: falha aqui nunca derruba o atendimento.

import { registrarCustoDaIa } from "./custoDaIa.ts";
import { bairroDaTabela, bairroPelosLugares, bairroPorApelido, type LugarDeSaoLuis } from "./agentePuro.ts";
import { semCusto } from "./semCusto.ts";
import { supabaseAdmin } from "./supabaseAdmin.ts";

const MODELO = Deno.env.get("BOT_BAIRRO_MODELO") ?? "claude-sonnet-5-5";

function evento(nome: string, dados: Record<string, unknown>) {
  console.log(JSON.stringify({ evento: nome, ...dados }));
}

export type BairroDeduzido = { bairro: string; fonte: "texto" | "memoria" | "lugares" | "internet"; evidencia: string | null };

// biome-ignore lint/suspicious/noExplicitAny: resposta externa da API
type Bloco = Record<string, any>;

type Achado = { bairro: string; lugar: string | null; evidencia: string };

async function pesquisarNaInternet(texto: string, bairros: string[]): Promise<Achado | null> {
  const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
  if (!apiKey) return null;
  const ferramenta = {
    name: "registrar_bairro",
    description: "Registra em qual bairro da lista fica o endereço, ou 'nenhum' se não der para saber com segurança.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        bairro: { type: "string", enum: [...bairros, "nenhum"] },
        lugar: {
          type: "string",
          description: "Só o nome do lugar pesquisado, sem rua nem número (ex.: 'Residencial Colinas'), ou vazio se for só uma rua.",
        },
        evidencia: { type: "string", description: "Em uma frase: o que a pesquisa mostrou e a fonte." },
      },
      required: ["bairro", "lugar", "evidencia"],
      additionalProperties: false,
    },
  };
  const messages: Bloco[] = [
    {
      role: "user",
      content: `Em qual bairro de São Luís (Maranhão) fica este endereço: "${texto}"?\n\nPesquise na internet (condomínio, residencial, conjunto, rua ou ponto de referência). Depois chame registrar_bairro com um bairro da lista abaixo, ou "nenhum" se não tiver segurança. Não chute.\n\nBAIRROS: ${bairros.join(", ")}`,
    },
  ];
  for (let volta = 0; volta < 3; volta++) {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({
        model: MODELO,
        max_tokens: 4000,
        output_config: { effort: "low" },
        tools: [
          {
            type: "web_search_20260209",
            name: "web_search",
            max_uses: 3,
            user_location: { type: "approximate", city: "São Luís", region: "Maranhão", country: "BR", timezone: "America/Fortaleza" },
          },
          ferramenta,
        ],
        tool_choice: { type: "auto" },
        messages,
      }),
      signal: AbortSignal.timeout(60000),
    });
    if (!res.ok) throw new Error(`Falha na pesquisa do bairro: ${res.status} ${(await res.text()).slice(0, 200)}`);
    const corpo = await res.json();
    await registrarCustoDaIa("bairro", MODELO, corpo.usage);
    const uso = (corpo.content ?? []).find((b: Bloco) => b.type === "tool_use" && b.name === "registrar_bairro");
    if (uso) {
      const bairro = String(uso.input?.bairro ?? "");
      if (!bairro || bairro === "nenhum" || !bairros.includes(bairro)) return null;
      const lugar = String(uso.input?.lugar ?? "").trim().slice(0, 120) || null;
      return { bairro, lugar, evidencia: String(uso.input?.evidencia ?? "").slice(0, 300) };
    }
    // a pesquisa no servidor parou no meio (pause_turn): reenvia para continuar
    if (corpo.stop_reason !== "pause_turn") return null;
    messages.push({ role: "assistant", content: corpo.content });
  }
  return null;
}

/**
 * Bairro da tabela para um endereço que não bate com nenhum bairro dela.
 * `texto`: o que o cliente disse (residencial, condomínio, rua…).
 */
export async function resolverBairro(texto: string | null | undefined, conversa?: number): Promise<BairroDeduzido | null> {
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
      evento("bot_bairro_deduzido", { conversa: conversa ?? null, fonte: "memoria", bairro: daMemoria });
      return { bairro: daMemoria, fonte: "memoria", evidencia: null };
    }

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

    // a mesma pergunta não é pesquisada de novo por 30 dias, nem quando a resposta foi "nenhum" (issue #537)
    const chave = `bairro:${t.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().slice(0, 200)}`;
    const { data: guardada } = await supabaseAdmin.from("bot_leituras_memo").select("pedidos").eq("chave", chave).maybeSingle();
    if (guardada) {
      const g = (guardada.pedidos ?? {}) as { bairro?: string | null; evidencia?: string | null };
      return g.bairro && bairros.includes(g.bairro) ? { bairro: g.bairro, fonte: "internet", evidencia: g.evidencia ?? null } : null;
    }
    if (semCusto()) return null;
    const achado = await pesquisarNaInternet(t, bairros);
    await supabaseAdmin
      .from("bot_leituras_memo")
      .upsert({ chave, pedidos: { bairro: achado?.bairro ?? null, evidencia: achado?.evidencia ?? null }, divergente: false })
      .then(() => {}, () => {});
    evento("bot_bairro_deduzido", { conversa: conversa ?? null, fonte: "internet", bairro: achado?.bairro ?? null });
    if (!achado) return null;
    // guarda o lugar descoberto (a conferir), para não pesquisar de novo; rua solta não vira memória
    if (achado.lugar && achado.lugar.length >= 4) {
      const { error } = await supabaseAdmin.from("bairro_aliases").insert({
        apelido: achado.lugar,
        bairro: achado.bairro,
        fonte: "internet",
        confirmado: false,
        evidencia: achado.evidencia,
      });
      if (error && !/duplicate key/.test(error.message)) {
        evento("bot_aviso", { aviso: "bairro_nao_memorizado", erro: error.message.slice(0, 200) });
      }
    }
    return { bairro: achado.bairro, fonte: "internet", evidencia: achado.evidencia };
  } catch (err) {
    evento("bot_aviso", { aviso: "bairro_nao_resolvido", conversa: conversa ?? null, erro: String(err).slice(0, 300) });
    return null;
  }
}

/** Texto do aviso que vai para o "Conferir" do rascunho. */
export function avisoDoBairro(original: string, d: BairroDeduzido): string {
  if (d.fonte === "texto") return `Bairro escrito no endereço: ${d.bairro}.`;
  if (d.fonte === "memoria") return `Bairro pela memória de endereços: ${original} fica no ${d.bairro}.`;
  if (d.fonte === "lugares") return `Bairro pelos lugares de São Luís: ${d.evidencia} fica no ${d.bairro}. Confira.`;
  return `Bairro deduzido pela internet: ${original} fica no ${d.bairro}. Confira.`;
}
