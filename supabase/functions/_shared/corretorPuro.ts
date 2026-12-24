// supabase/functions/_shared/corretorPuro.ts
//
// Corretor automático de reservas (issue #841) — regras PURAS, sem rede. A rotina (Claude na nuvem)
// só lê e propõe; aqui o código CONFERE. A regra de "pode corrigir sozinho" NÃO é reescrita:
// decidirDoCorretor envolve decidirRevisao (revisaoPura.ts), com a prova conferida na própria
// mensagem citada (evidencia literal + autor cliente). Cancelamento, preço, nome, tipo: nunca.
// Ver docs/arion-evolucao/corretor-automatico.md.

import { normalizarTexto } from "./grafia.ts";
import { enderecoTrocado } from "./confirmacaoAoCliente.ts";
import { naoPerguntarPorAudioNaoLido, PERGUNTAS_AO_CLIENTE, viagemDeHojeJaSaiu } from "./rascunhoPuro.ts";
import {
  type Achado,
  type CampoDaRevisao,
  type Correcao,
  decidirRevisao,
  evidenciaNaConversa,
  type FalaDaRevisao,
  type ReservaRevisada,
} from "./revisaoPura.ts";

export const CAMPOS_DO_CORRETOR = ["data", "sentido", "ponto", "bairro", "embarque", "desembarque", "quantidade"] as const;
export type CampoDoCorretor = (typeof CAMPOS_DO_CORRETOR)[number];
export type CategoriaDoCorretor = "endereco" | "bairro" | "quantidade" | "ponto" | "data" | "sentido";
export const CAUSAS = ["leitura", "regra", "conhecimento_ausente", "lugar_desconhecido", "ferramenta", "dado", "transcricao", "nao_e_erro"];
export const MOTIVOS_DE_REGISTRO = [
  "sem_erro", "mudou_de_ideia_ja_certo", "precisa_dono_preco", "precisa_dono_vaga", "cancelamento_sem_prova",
  "cancelamento_pedido", "divergencia_sem_prova", "equipe_mexeu_depois", "fora_do_catalogo", "conteudo_suspeito",
  "ja_corrigido_por_pessoa",
];
export const JANELA_DA_PERGUNTA_DIAS = 3;

export type AchadoDoCorretor = {
  campo: CampoDoCorretor;
  valor_atual: string | null;
  valor_correto: string | null;
  evidencia: string;
  mensagem_id: string;
  quem_errou: Achado["quem_errou"];
  certeza: Achado["certeza"];
  explicacao: string;
};

export type PedidoDoCorretor = {
  reservation_id: string;
  versao: string;
  acao: "corrigir" | "perguntar";
  achados: AchadoDoCorretor[];
  codigo: string | null;
  causa: string;
  modulo: string;
  correlation_id: string | null;
};

const s = (v: unknown, max: number): string => (typeof v === "string" || typeof v === "number" ? String(v).replace(/\s+/g, " ").trim().slice(0, max) : "");

/** Valida o JSON da rotina (nada do que ela manda é confiável). Recusa o pedido inteiro ao primeiro defeito. */
export function validarPedidoDoCorretor(bruto: unknown): { ok: true; pedido: PedidoDoCorretor } | { ok: false; codigo: string; detalhe: string } {
  const b = (bruto ?? {}) as Record<string, unknown>;
  const falha = (codigo: string, detalhe: string) => ({ ok: false as const, codigo, detalhe });
  const reservation_id = s(b.reservation_id, 60);
  const versao = s(b.versao, 80);
  if (!reservation_id || !versao) return falha("PEDIDO_INVALIDO", "reservation_id e versao são obrigatórios");
  if (b.acao !== "corrigir" && b.acao !== "perguntar") return falha("PEDIDO_INVALIDO", "acao deve ser corrigir ou perguntar");
  const causa = s(b.causa, 40);
  if (!CAUSAS.includes(causa)) return falha("PEDIDO_INVALIDO", "causa fora da lista");
  const modulo = s(b.modulo, 80);
  const correlation_id = s(b.correlation_id, 80) || null;
  const comum = { reservation_id, versao, causa, modulo, correlation_id };
  if (b.acao === "perguntar") {
    const codigo = s(b.codigo, 40);
    if (!(codigo in PERGUNTAS_AO_CLIENTE)) return falha("FORA_DO_CATALOGO", "código de pergunta fora do catálogo");
    return { ok: true, pedido: { ...comum, acao: "perguntar", achados: [], codigo } };
  }
  const lista = Array.isArray(b.achados) ? (b.achados as Record<string, unknown>[]) : [];
  if (lista.length < 1 || lista.length > CAMPOS_DO_CORRETOR.length) return falha("PEDIDO_INVALIDO", "achados: de 1 a 7");
  const achados: AchadoDoCorretor[] = [];
  for (const a of lista) {
    const campo = s(a?.campo, 20);
    if (!(CAMPOS_DO_CORRETOR as readonly string[]).includes(campo)) return falha("CAMPO_PROIBIDO", `campo não permitido: ${campo.slice(0, 20)}`);
    if (achados.some((x) => x.campo === campo)) return falha("PEDIDO_INVALIDO", "campo repetido");
    const evidencia = s(a.evidencia, 400);
    const mensagem_id = s(a.mensagem_id, 60);
    const valor_correto = s(a.valor_correto, 200) || null;
    if (!evidencia || !mensagem_id) return falha("PROVA_NAO_CONFERE", "achado sem evidencia ou mensagem_id");
    if (!valor_correto) return falha("PEDIDO_INVALIDO", `valor_correto vazio em ${campo}`);
    const certeza = a.certeza === "alta" || a.certeza === "media" ? a.certeza : "baixa";
    const quem = ["bot", "cliente", "equipe"].includes(String(a.quem_errou)) ? (a.quem_errou as Achado["quem_errou"]) : "desconhecido";
    achados.push({
      campo: campo as CampoDoCorretor, valor_atual: s(a.valor_atual, 200) || null, valor_correto, evidencia, mensagem_id,
      quem_errou: quem, certeza, explicacao: s(a.explicacao, 300),
    });
  }
  return { ok: true, pedido: { ...comum, acao: "corrigir", achados, codigo: null } };
}

export const categoriaDoAchado = (campo: CampoDoCorretor): CategoriaDoCorretor =>
  campo === "embarque" || campo === "desembarque" ? "endereco" : campo;

/** A evidência está DENTRO da mensagem citada (não só em qualquer lugar da conversa). */
export const evidenciaNaMensagem = (evidencia: string, texto: string): boolean => evidenciaNaConversa(evidencia, texto);

/** AGENTS §8: mudou dia, sentido, ponto, quantidade ou TROCOU o endereço = avisa; só completar endereço = não. */
export function avisoNecessario(r: ReservaRevisada, c: Correcao): "necessario" | "nao_precisa" {
  if (c.data && c.data !== r.data) return "necessario";
  if (c.sentido && c.sentido !== r.direcao) return "necessario";
  if (c.ponto && c.ponto !== r.ponto) return "necessario";
  if (c.quantidade && c.quantidade !== r.quantidade) return "necessario";
  const antes = { bairro: r.bairro, embarque: r.embarque };
  const depois = { bairro: "bairro" in c ? c.bairro : undefined, embarque: "embarque" in c ? c.embarque : undefined };
  return enderecoTrocado(antes, depois) ? "necessario" : "nao_precisa";
}

export type MensagemDoCorretor = { id: string; em: string; quem: "cliente" | "equipe" | "bot"; texto: string };
export type ConfigDoCorretor = {
  ligado: boolean;
  /** por categoria; ausente = sombra. A sombra em si é decidida pelo banco (fn_corretor_corrigir). */
  categorias: Partial<Record<CategoriaDoCorretor, "aplicar" | "sombra" | "desligada">>;
};
/**
 * Equipe ativa na conversa, limite do dia, 1 correção por reserva em 30 dias, vaga, duplicidade, viagem e trava
 * de conversa são do BANCO (fn_corretor_corrigir / fn_corretor_pode_agir): não se repetem aqui. Ver interpretarRespostaDoBanco.
 */
export type ContextoDoCorretor = {
  reserva: ReservaRevisada;
  mensagens: MensagemDoCorretor[];
  hoje: string; // AAAA-MM-DD
  horaAgora: string | null; // HH:MM em São Luís
  pontos: { ida: string[]; volta: string[] };
  bairros?: { neighborhood: string }[];
  locaisDeOutros?: string[];
  mudancasDaEquipe?: Partial<Record<CampoDaRevisao, string>>;
  config: ConfigDoCorretor;
  jaPerguntado: string[];
};

export type EstadoDaDecisao = "corrigir" | "perguntar" | "registrar" | "recusar";
export type DecisaoDoCorretor = {
  estado: EstadoDaDecisao;
  codigo: string;
  /** motivo da lista fechada de fn_corretor_registrar (só quando estado = registrar) */
  motivo?: string;
  correcao?: Correcao;
  categorias?: CategoriaDoCorretor[];
  aviso?: "necessario" | "nao_precisa";
};

const dias = (de: string, ate: string) => Math.round((Date.parse(ate) - Date.parse(de)) / 86400000);
const d = (estado: EstadoDaDecisao, codigo: string, extra: Partial<DecisaoDoCorretor> = {}): DecisaoDoCorretor => ({ estado, codigo, ...extra });
const registrar = (codigo: string, motivo: string) => d("registrar", codigo, { motivo });

/** Travas que valem para corrigir e para perguntar. null = segue. */
function travasComuns(ctx: ContextoDoCorretor): DecisaoDoCorretor | null {
  const r = ctx.reserva;
  if (!ctx.config.ligado) return d("recusar", "DESLIGADO");
  if (r.tipo === "encomenda") return registrar("ENCOMENDA", "fora_do_catalogo");
  if (!["confirmada", "pendente", "espera"].includes(r.status)) return d("recusar", "RESERVA_INATIVA");
  if (r.data < ctx.hoje || (r.data === ctx.hoje && viagemDeHojeJaSaiu(r.direcao, ctx.horaAgora))) return d("recusar", "VIAGEM_SAIU");
  return null;
}

export function decidirDoCorretor(pedido: PedidoDoCorretor, ctx: ContextoDoCorretor): DecisaoDoCorretor {
  const r = ctx.reserva;
  if (pedido.reservation_id !== r.id) return d("recusar", "RESERVA_DIFERENTE");
  const trava = travasComuns(ctx);
  if (trava) return trava;

  if (pedido.acao === "perguntar") {
    const codigo = pedido.codigo ?? "";
    if (!(codigo in PERGUNTAS_AO_CLIENTE)) return registrar("FORA_DO_CATALOGO", "fora_do_catalogo");
    if (ctx.jaPerguntado.includes(codigo)) return d("recusar", "JA_PERGUNTADO");
    if (dias(ctx.hoje, r.data) > JANELA_DA_PERGUNTA_DIAS) return registrar("FORA_DA_JANELA", "fora_do_catalogo");
    if (naoPerguntarPorAudioNaoLido(ctx.mensagens.filter((m) => m.quem === "cliente").map((m) => m.texto))) return registrar("AUDIO_NAO_LIDO", "fora_do_catalogo");
    return d("perguntar", codigo);
  }

  // prova literal: na MENSAGEM citada, escrita pelo CLIENTE. Campo sem prova (alucinação) = recusa.
  const citadas: MensagemDoCorretor[] = [];
  for (const a of pedido.achados) {
    const m = ctx.mensagens.find((x) => String(x.id) === a.mensagem_id);
    if (!m || m.quem !== "cliente" || !evidenciaNaMensagem(a.evidencia, m.texto)) return d("recusar", "PROVA_NAO_CONFERE");
    // o banco exige o valor DENTRO da fala em bairro, embarque e desembarque (segunda conferência, 218)
    if (["bairro", "embarque", "desembarque"].includes(a.campo) && !` ${normalizarTexto(a.evidencia)} `.includes(normalizarTexto(a.valor_correto ?? ""))) {
      return d("recusar", "PROVA_NAO_CONFERE");
    }
    citadas.push(m);
  }
  const categorias = [...new Set(pedido.achados.map((a) => categoriaDoAchado(a.campo)))];
  if (categorias.some((c) => ctx.config.categorias[c] === "desligada")) return registrar("CATEGORIA_DESLIGADA", "fora_do_catalogo");

  const falas: FalaDaRevisao[] = citadas.map((m) => ({ em: m.em, texto: m.texto, quem: "cliente" }));
  const achados: Achado[] = pedido.achados.map((a) => ({ ...a, reserva_id: r.id }));
  const res = decidirRevisao(achados, {
    reservas: [r],
    conversa: citadas.map((m) => m.texto).join("\n"),
    hoje: ctx.hoje,
    pontos: ctx.pontos,
    falas,
    horaAgora: ctx.horaAgora,
    mudancasDaEquipe: ctx.mudancasDaEquipe ? { [r.id]: ctx.mudancasDaEquipe } : undefined,
    bairros: ctx.bairros,
    locaisDeOutros: ctx.locaisDeOutros,
  });
  const correcao = res.correcoes[0];
  if (!correcao) {
    const equipe = pedido.achados.some((a) => ctx.mudancasDaEquipe?.[a.campo]);
    return equipe ? registrar("EQUIPE_MEXEU_DEPOIS", "equipe_mexeu_depois") : registrar("NAO_CORRIGE_SOZINHO", "divergencia_sem_prova");
  }
  // um achado que o revisor não aceitou junto com os aceitos: não aplica metade (prefere não agir)
  if (res.pendencias.length || res.descartados.length) return registrar("CORRECAO_PARCIAL", "divergencia_sem_prova");
  return d("corrigir", "CORRIGIR", { correcao, categorias, aviso: avisoNecessario(r, correcao) });
}

/** O pedido no formato de fn_corretor_corrigir(p_pedido). preco_tabela SEMPRE presente (null = tabela sem preço). */
export function pedidoParaOBanco(p: PedidoDoCorretor, precoTabela: number | null): Record<string, unknown> {
  return {
    reservation_id: p.reservation_id,
    versao: p.versao,
    correlation_id: p.correlation_id,
    causa: p.causa,
    modulo: p.modulo,
    preco_tabela: precoTabela,
    achados: p.achados.map((a) => ({ campo: a.campo, valor_correto: a.valor_correto, evidencia: a.evidencia, mensagem_id: a.mensagem_id })),
  };
}

/**
 * O que fazer com a resposta de fn_corretor_corrigir: nada, esperar (equipe atendendo), registrar (com motivo da lista
 * fechada de fn_corretor_registrar) ou parar a execução da rotina (DESLIGADO, LIMITE_DIA). Nunca insiste no mesmo item.
 */
export function interpretarRespostaDoBanco(res: Record<string, unknown> | null): { acao: "nada" | "esperar" | "registrar" | "parar"; motivo?: string; codigo: string } {
  const codigo = String(res?.codigo ?? "SEM_RESPOSTA");
  if (res?.success === true) return { acao: "nada", codigo };
  if (codigo === "DESLIGADO" || codigo === "LIMITE_DIA") return { acao: "parar", codigo };
  const sugerida = res?.acao_sugerida;
  if (sugerida === "esperar") return { acao: "esperar", codigo };
  if (sugerida !== "registrar") return { acao: "nada", codigo };
  const motivo = (
    { SEM_VAGA: "precisa_dono_vaga", VENDAS_FECHADAS: "precisa_dono_vaga", EQUIPE_MEXEU_DEPOIS: "equipe_mexeu_depois" } as Record<string, string>
  )[codigo] ??
    (["ENCOMENDA", "RESERVA_INATIVA", "VIAGEM_JA_SAIU", "VIAGEM_CANCELADA", "CATEGORIA_DESLIGADA"].includes(codigo)
      ? "fora_do_catalogo"
      : "divergencia_sem_prova");
  return { acao: "registrar", motivo, codigo };
}

// ---- adaptação do item de fn_corretor_fila (217) para o contexto ----

type Linha = Record<string, unknown>;
const txt = (v: unknown): string | null => (v == null || v === "" ? null : String(v));
/** "AAAA-MM-DD HH:MM" (America/Fortaleza, UTC-3) vira ISO com fuso; já em ISO fica como está. */
const isoDoBanco = (v: unknown): string => {
  const s = String(v ?? "");
  return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(s) ? `${s.replace(" ", "T")}:00-03:00` : s;
};
export const mesmoInstante = (a: unknown, b: unknown): boolean => {
  const x = Date.parse(String(a ?? "")), y = Date.parse(String(b ?? ""));
  return !Number.isNaN(x) && x === y;
};

/** Item {reservation_id, versao, reserva, outras_reservas, sinais, pontos_validos, ja_perguntado, mensagens} + settings.corretor. */
export function contextoDaFila(item: Linha, cfg: Linha | null, agora: { hoje: string; horaAgora: string | null }): ContextoDoCorretor {
  const r = (item.reserva ?? {}) as Linha;
  const reserva: ReservaRevisada = {
    id: String(item.reservation_id ?? ""), data: String(r.data ?? ""), direcao: r.sentido === "volta" ? "volta" : "ida", trip_id: "",
    ponto: txt(r.ponto), bairro: txt(r.bairro), embarque: txt(r.embarque), desembarque: txt(r.desembarque),
    quantidade: Number(r.quantidade ?? 1), valor: null,
    tipo: r.tipo === "encomenda" ? "encomenda" : "passagem", status: String(r.status ?? ""),
    criada_pelo_bot: r.origem !== "agendado_equipe", criada_em: isoDoBanco(r.criada_em),
  };
  const pv = (item.pontos_validos ?? {}) as Linha;
  const lista = (v: unknown) => (Array.isArray(v) ? v.map((x) => String((x as Linha)?.code ?? x).toLowerCase()) : []);
  const ms = Array.isArray(item.mensagens) ? (item.mensagens as Linha[]) : [];
  const cats = (cfg?.categorias ?? {}) as Record<string, string>;
  return {
    reserva,
    mensagens: ms.map((m) => ({ id: String(m.id), em: isoDoBanco(m.quando ?? m.em), quem: m.autor === "cliente" ? "cliente" : m.autor === "equipe" ? "equipe" : "bot", texto: String(m.texto ?? "") })),
    hoje: agora.hoje,
    horaAgora: agora.horaAgora,
    pontos: { ida: lista(pv.ida), volta: lista(pv.volta) },
    config: {
      ligado: cfg?.ligado !== false, // o banco também assume ligado quando não há settings.corretor (fn_corretor_cfg)
      categorias: Object.fromEntries(Object.entries(cats).filter(([, v]) => ["aplicar", "sombra", "desligada"].includes(v))),
    },
    jaPerguntado: Array.isArray(item.ja_perguntado) ? (item.ja_perguntado as unknown[]).map(String) : [],
  };
}

/** Linha de log: nunca texto de conversa nem dado pessoal. */
export const logDaDecisao = (p: PedidoDoCorretor, dec: DecisaoDoCorretor) => ({
  evento: dec.estado === "recusar" ? "corretor_recusou" : "corretor_decidiu",
  reserva: p.reservation_id.slice(0, 8), acao: p.acao, estado: dec.estado, codigo: dec.codigo, causa: p.causa, correlation_id: p.correlation_id,
});
